<?php
/**
 * POD IoT device in PHP: the core that a real device's firmware would contain.
 *
 *  - reads its sensors (simulated here, with slow drift like real water-quality sensors)
 *  - puts every sample in a local queue FIRST, then sends the queue to the API
 *  - each batch has its own Idempotency-Key, kept across retries: a retry after a timeout can never
 *    store the same readings twice
 *  - API down / network error / HTTP 5xx: the batch stays queued and is retried later with
 *    exponential backoff (30 s, 60 s, 2 min ... max 1 h); nothing is lost while the API is away
 *  - HTTP 429: waits for Retry-After
 *  - HTTP 401/403: the key was revoked or is wrong: stops sending (keeps the data) until a new key is set
 *  - HTTP 400/409/413/422: the API refused the batch itself: dropped and logged (retrying cannot help)
 *
 * Works on PHP 7.4 - 8.x, on shared hosting (cPanel): files only, no database, cURL if available.
 * Data files are PHP files that start with "<?php exit; ?>", so they cannot be downloaded over the web.
 */
declare(strict_types=1);

const POD_VERSION = '1.2.0';
const POD_QUEUE_MAX = 2000;       // batches kept while the API is unreachable (oldest dropped beyond)
const POD_LOG_MAX = 300;          // log lines kept

define('POD_DATA', rtrim((string) (getenv('POD_DATA_DIR') ?: __DIR__ . '/../data'), '/'));

/** Parameters the device can measure: unit sent, normal start value, drift per sample, normal range. */
function pod_sensors(): array
{
    return [
        'ph'               => ['unit' => 'pH',    'start' => 7.2,   'step' => 0.05, 'min' => 6.8,   'max' => 7.8,   'dp' => 2],
        'temperature'      => ['unit' => '°C',    'start' => 27.0,  'step' => 0.2,  'min' => 24.0,  'max' => 31.0,  'dp' => 1],
        'humidity'         => ['unit' => '%',     'start' => 60.0,  'step' => 1.0,  'min' => 45.0,  'max' => 75.0,  'dp' => 0],
        'dissolved_oxygen' => ['unit' => 'mg/L',  'start' => 7.5,   'step' => 0.1,  'min' => 5.5,   'max' => 9.0,   'dp' => 2],
        'turbidity'        => ['unit' => 'NTU',   'start' => 3.0,   'step' => 0.3,  'min' => 1.0,   'max' => 8.0,   'dp' => 1],
        'conductivity'     => ['unit' => 'µS/cm', 'start' => 450.0, 'step' => 8.0,  'min' => 380.0, 'max' => 520.0, 'dp' => 0],
        'pressure'         => ['unit' => 'kPa',   'start' => 101.3, 'step' => 0.2,  'min' => 99.0,  'max' => 104.0, 'dp' => 1],
        'battery_voltage'  => ['unit' => 'V',     'start' => 12.6,  'step' => 0.0,  'min' => 11.6,  'max' => 12.7,  'dp' => 2],
    ];
}

/** Modes: how the "sensors" behave (to demonstrate alerts, quarantine and offline detection). */
function pod_modes(): array
{
    return [
        'normal'  => 'Normal: values drift inside their normal range',
        'breach'  => 'Breach: pH 9.2, temperature 38 °C, dissolved oxygen 3 mg/L (opens threshold alerts)',
        'faulty'  => 'Faulty sensor: pH 19.5 (impossible) and a wrong unit (readings are quarantined)',
        'offline' => 'Offline: the device stops reporting (the API marks it STALE, then OFFLINE, and opens an offline alert)',
    ];
}

// ------------------------------------------------------------------ storage

function pod_read(string $name, array $default): array
{
    $file = POD_DATA . "/$name.php";
    if (!is_file($file)) {
        return $default;
    }
    $raw = (string) file_get_contents($file);
    $pos = strpos($raw, "\n");
    $value = json_decode($pos === false ? '' : substr($raw, $pos + 1), true);
    return is_array($value) ? array_replace($default, $value) : $default;
}

function pod_write(string $name, array $value): void
{
    if (!is_dir(POD_DATA) && !mkdir(POD_DATA, 0700, true)) {
        throw new RuntimeException('Cannot create the data folder ' . POD_DATA);
    }
    $file = POD_DATA . "/$name.php";
    $tmp = $file . '.' . bin2hex(random_bytes(4)) . '.tmp';
    $json = json_encode($value, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT | JSON_PRESERVE_ZERO_FRACTION);
    if (file_put_contents($tmp, "<?php exit; ?>\n" . $json, LOCK_EX) === false || !rename($tmp, $file)) {
        @unlink($tmp);
        throw new RuntimeException("Cannot write $file (check folder permissions)");
    }
}

function pod_settings(): array
{
    $s = pod_read('settings', [
        'api_url' => '',
        'device_id' => '',
        'device_key' => '',
        'interval_sec' => 60,
        'mode' => 'normal',
        'hold' => false,
        'parameters' => ['ph', 'temperature', 'dissolved_oxygen', 'turbidity', 'battery_voltage'],
        'temp_unit' => '°C',
        'cron_token' => '',
    ]);
    if ($s['cron_token'] === '') {
        $s['cron_token'] = bin2hex(random_bytes(16));
        pod_write('settings', $s);
    }
    return $s;
}

function pod_save_settings(array $changes): array
{
    $s = array_replace(pod_settings(), $changes);
    pod_write('settings', $s);
    return $s;
}

function pod_state(): array
{
    return pod_read('state', [
        'sensors' => [],
        'last_sample_at' => 0,
        'last_cron_at' => 0,
        'last_cron_php' => '',
        'last_send_at' => 0,
        'last_result' => null,
        'key_rejected' => false,
        'samples' => 0,
        'sent_batches' => 0,
    ]);
}

function pod_save_state(array $state): void
{
    pod_write('state', $state);
}

function pod_queue(): array
{
    return pod_read('queue', ['batches' => []])['batches'];
}

function pod_save_queue(array $batches): void
{
    pod_write('queue', ['batches' => array_values($batches)]);
}

function pod_log(string $level, string $message, array $extra = []): void
{
    $log = pod_read('log', ['lines' => []])['lines'];
    $log[] = ['at' => gmdate('Y-m-d H:i:s'), 'level' => $level, 'message' => $message] + ($extra ? ['extra' => $extra] : []);
    pod_write('log', ['lines' => array_slice($log, -POD_LOG_MAX)]);
}

function pod_log_lines(int $n = 60): array
{
    return array_reverse(array_slice(pod_read('log', ['lines' => []])['lines'], -$n));
}

/** One process at a time (cron and a button press must not send the same batch together). */
function pod_locked(callable $fn)
{
    if (!is_dir(POD_DATA)) {
        mkdir(POD_DATA, 0700, true);
    }
    $fh = fopen(POD_DATA . '/.lock', 'c');
    if (!$fh || !flock($fh, LOCK_EX)) {
        throw new RuntimeException('Cannot lock the data folder');
    }
    try {
        return $fn();
    } finally {
        flock($fh, LOCK_UN);
        fclose($fh);
    }
}

function pod_configured(array $s): bool
{
    return $s['api_url'] !== '' && $s['device_id'] !== '' && $s['device_key'] !== '';
}

function pod_base_url(string $url): string
{
    $url = rtrim(trim($url), '/');
    return (string) preg_replace('#/api/v1$#', '', $url);
}

function pod_uuid(): string
{
    $b = random_bytes(16);
    $b[6] = chr((ord($b[6]) & 0x0f) | 0x40);
    $b[8] = chr((ord($b[8]) & 0x3f) | 0x80);
    return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($b), 4));
}

// ------------------------------------------------------------------ sensors

/** Reads the (simulated) sensors once and returns the telemetry readings, time-stamped now (UTC). */
function pod_read_sensors(array $s, array &$state): array
{
    $defs = pod_sensors();
    // millisecond time, always later than the previous sample: the API treats the same
    // device + parameter + time as one reading (a resend), so two samples must never share a time
    $ms = max((int) floor(microtime(true) * 1000), (int) ($state['last_recorded_ms'] ?? 0) + 1);
    $state['last_recorded_ms'] = $ms;
    $now = gmdate('Y-m-d\TH:i:s', intdiv($ms, 1000)) . sprintf('.%03dZ', $ms % 1000);
    $readings = [];
    foreach ($s['parameters'] as $name) {
        if (!isset($defs[$name])) {
            continue;
        }
        $d = $defs[$name];
        $v = isset($state['sensors'][$name]) ? (float) $state['sensors'][$name] : $d['start'];
        if ($name === 'battery_voltage') {
            $v -= 0.002;                              // slowly drains, "recharged" at the bottom
            if ($v < $d['min']) {
                $v = $d['max'];
            }
        } else {
            $v += (mt_rand(-1000, 1000) / 1000) * $d['step'];
            $v = max($d['min'], min($d['max'], $v));
        }
        $state['sensors'][$name] = $v;

        $value = $v;
        $unit = $d['unit'];
        if ($s['mode'] === 'breach') {
            $breach = ['ph' => 9.2, 'temperature' => 38.0, 'dissolved_oxygen' => 3.1, 'turbidity' => 60.0];
            if (isset($breach[$name])) {
                $value = $breach[$name] + mt_rand(0, 20) / 100;
            }
        }
        if ($s['mode'] === 'faulty' && $name === 'ph') {
            $value = 19.5;                             // outside the physical range 0-14: quarantined
        }
        if ($name === 'temperature' && $s['temp_unit'] === '°F') {
            $value = $value * 9 / 5 + 32;              // the API converts it back to °C
            $unit = '°F';
        }
        $readings[] = ['parameter' => $name, 'value' => round($value, $d['dp']), 'unit' => $unit, 'recordedAt' => $now];
    }
    if ($s['mode'] === 'faulty') {
        $readings[] = ['parameter' => 'turbidity', 'value' => 5, 'unit' => 'furlongs', 'recordedAt' => $now];
    }
    return $readings;
}

/** Takes one sample and puts it in the queue (it is sent by pod_flush). */
function pod_sample(): array
{
    return pod_locked(function () {
        $s = pod_settings();
        $state = pod_state();
        $readings = pod_read_sensors($s, $state);
        if (!$readings) {
            return ['queued' => false, 'reason' => 'no parameters selected'];
        }
        $queue = pod_queue();
        $queue[] = [
            'id' => pod_uuid(),                       // = Idempotency-Key, the same on every retry
            'created_at' => time(),
            'attempts' => 0,
            'next_try' => 0,
            'body' => ['deviceId' => $s['device_id'], 'readings' => $readings],
        ];
        $dropped = 0;
        while (count($queue) > POD_QUEUE_MAX) {
            array_shift($queue);
            $dropped++;
        }
        pod_save_queue($queue);
        $state['last_sample_at'] = time();
        $state['samples']++;
        pod_save_state($state);
        if ($dropped) {
            pod_log('warn', "Queue full: dropped the $dropped oldest batch(es)");
        }
        return ['queued' => true, 'readings' => count($readings), 'queue' => count($queue)];
    });
}

// ------------------------------------------------------------------ HTTP

function pod_http(string $method, string $url, array $headers = [], $body = null, int $timeout = 15): array
{
    $payload = $body === null ? null : json_encode($body, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION);
    $headers = array_merge(['Accept: application/json', 'User-Agent: POD-PHP-Device/' . POD_VERSION], $headers);
    if ($payload !== null) {
        $headers[] = 'Content-Type: application/json';
    }
    $started = microtime(true);
    $status = 0;
    $raw = '';
    $error = '';
    $respHeaders = [];

    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 8,
            CURLOPT_TIMEOUT => $timeout,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_HEADERFUNCTION => function ($c, $line) use (&$respHeaders) {
                $p = strpos($line, ':');
                if ($p !== false) {
                    $respHeaders[strtolower(trim(substr($line, 0, $p)))] = trim(substr($line, $p + 1));
                }
                return strlen($line);
            },
        ]);
        if ($payload !== null) {
            curl_setopt($ch, CURLOPT_POSTFIELDS, $payload);
        }
        $raw = curl_exec($ch);
        if ($raw === false) {
            $error = curl_error($ch);
            $raw = '';
        } else {
            $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        }
        curl_close($ch);
    } else {
        $ctx = stream_context_create(['http' => [
            'method' => $method,
            'header' => implode("\r\n", $headers),
            'content' => $payload ?? '',
            'timeout' => $timeout,
            'ignore_errors' => true,
            'follow_location' => 0,
        ]]);
        $result = @file_get_contents($url, false, $ctx);
        if ($result === false) {
            $error = (error_get_last()['message'] ?? 'request failed');
        } else {
            $raw = $result;
            foreach ($http_response_header ?? [] as $i => $line) {
                if ($i === 0 && preg_match('#HTTP/\S+\s+(\d{3})#', $line, $m)) {
                    $status = (int) $m[1];
                } elseif (($p = strpos($line, ':')) !== false) {
                    $respHeaders[strtolower(trim(substr($line, 0, $p)))] = trim(substr($line, $p + 1));
                }
            }
        }
    }
    $decoded = json_decode($raw, true);
    return [
        'status' => $status,
        'body' => $decoded === null && $raw !== '' ? $raw : $decoded,
        'headers' => $respHeaders,
        'error' => $error,
        'ms' => (int) round((microtime(true) - $started) * 1000),
    ];
}

function pod_problem(array $r): string
{
    if ($r['status'] === 0) {
        return 'no connection: ' . $r['error'];
    }
    $b = $r['body'];
    if (is_array($b)) {
        $detail = (string) ($b['detail'] ?? ($b['message'] ?? ''));
        if (!empty($b['errors']) && is_array($b['errors'])) {
            $parts = [];
            foreach ($b['errors'] as $e) {
                $parts[] = ($e['field'] ?? '?') . ': ' . implode(', ', (array) ($e['messages'] ?? []));
            }
            $detail .= ' (' . implode('; ', $parts) . ')';
        }
        return "HTTP {$r['status']} $detail";
    }
    return "HTTP {$r['status']} " . substr(strip_tags((string) $b), 0, 200);
}

/**
 * Asks the API whether this key may send for this device, without storing anything: an empty batch
 * passes the key check first and is then refused as invalid (422). 401 = key unknown/revoked/expired,
 * 403 = the key belongs to another device. Returns ['ok' => true|false|null (could not check), 'text' => ...].
 */
function pod_check_key(string $apiUrl, string $deviceId, string $key): array
{
    $url = pod_base_url($apiUrl) . '/api/v1/devices/' . rawurlencode($deviceId) . '/telemetry';
    $r = pod_http('POST', $url, ['X-Device-Key: ' . $key], ['readings' => []]);
    if ($r['status'] === 422 || $r['status'] === 400) {
        return ['ok' => true, 'text' => "the API accepts this key for $deviceId"];
    }
    if ($r['status'] === 401) {
        return ['ok' => false, 'text' => 'the API does not accept this key (mistyped, revoked, or replaced by Rotate key more than 24 h ago)'];
    }
    if ($r['status'] === 403) {
        return ['ok' => false, 'text' => "this key belongs to ANOTHER device, not $deviceId. Use the Device ID the key was created for (see the device's API keys in the dashboard), or register a new device"];
    }
    return ['ok' => null, 'text' => 'could not check the key now: ' . pod_problem($r)];
}

// ------------------------------------------------------------------ sending

/** Sends queued batches, oldest first. Stops at the first batch that cannot be delivered now. */
function pod_flush(int $max = 30): array
{
    return pod_locked(function () use ($max) {
        $s = pod_settings();
        $state = pod_state();
        $queue = pod_queue();
        $out = ['sent' => 0, 'dropped' => 0, 'left' => count($queue), 'stopped' => ''];
        if (!pod_configured($s)) {
            $out['stopped'] = 'not linked to the API yet (API URL, device ID and key)';
            return $out;
        }
        if ($state['key_rejected']) {
            $out['stopped'] = 'the API refused the device key: set a new key (rotate it in the dashboard)';
            return $out;
        }
        $url = pod_base_url($s['api_url']) . '/api/v1/devices/' . rawurlencode($s['device_id']) . '/telemetry';
        $now = time();

        foreach (array_keys($queue) as $i) {
            if ($out['sent'] + $out['dropped'] >= $max) {
                break;
            }
            $batch = $queue[$i];
            if ($batch['next_try'] > $now) {
                $out['stopped'] = 'waiting to retry at ' . gmdate('H:i:s', (int) $batch['next_try']) . ' UTC';
                break;
            }
            $batch['body']['deviceId'] = $s['device_id'];
            $r = pod_http('POST', $url, ['X-Device-Key: ' . $s['device_key'], 'Idempotency-Key: ' . $batch['id']], $batch['body']);
            $state['last_send_at'] = time();
            $n = count($batch['body']['readings']);
            $age = time() - (int) $batch['created_at'];

            if ($r['status'] >= 200 && $r['status'] < 300) {
                $b = is_array($r['body']) ? $r['body'] : [];
                $replayed = ($r['headers']['idempotent-replayed'] ?? '') === 'true';
                $msg = sprintf('Sent %d reading(s): accepted %d, duplicates %d, quarantined %d%s%s (%d ms)',
                    $n, $b['accepted'] ?? 0, $b['duplicates'] ?? 0, $b['quarantined'] ?? 0,
                    $replayed ? ', REPLAYED (already stored by an earlier try)' : '',
                    $age > 90 ? ", delivered {$age} s late from the queue" : '', $r['ms']);
                pod_log(($b['quarantined'] ?? 0) ? 'warn' : 'ok', $msg, ['batch' => $batch['id'], 'response' => $b]);
                unset($queue[$i]);
                $out['sent']++;
                $state['sent_batches']++;
                $state['last_result'] = ['at' => time(), 'ok' => true, 'text' => $msg];
                continue;
            }

            $problem = pod_problem($r);
            if ($r['status'] === 401 || $r['status'] === 403) {
                $state['key_rejected'] = true;
                $out['stopped'] = "the API refused the device key ($problem)";
                pod_log('error', "Key refused, sending stopped; readings stay queued. $problem", ['batch' => $batch['id']]);
                $state['last_result'] = ['at' => time(), 'ok' => false, 'text' => "Key refused: $problem"];
                break;
            }
            if (in_array($r['status'], [400, 404, 409, 413, 422], true)) {
                pod_log('error', "Batch refused by the API and dropped (retrying cannot help): $problem", ['batch' => $batch['id'], 'body' => $batch['body']]);
                unset($queue[$i]);
                $out['dropped']++;
                $state['last_result'] = ['at' => time(), 'ok' => false, 'text' => "Refused: $problem"];
                continue;
            }
            // 0 (network), 408, 429, 5xx: keep it and try again later
            $batch['attempts']++;
            $wait = $r['status'] === 429
                ? max(5, (int) ($r['headers']['retry-after'] ?? 60))
                : min(3600, 30 * (2 ** min(7, $batch['attempts'] - 1)));
            $batch['next_try'] = time() + $wait;
            $queue[$i] = $batch;
            $out['stopped'] = "$problem - retry in {$wait} s";
            pod_log('warn', "Not delivered ($problem). Kept in the queue, retry #{$batch['attempts']} in {$wait} s with the same Idempotency-Key", ['batch' => $batch['id']]);
            $state['last_result'] = ['at' => time(), 'ok' => false, 'text' => "API unreachable: $problem"];
            break;
        }
        pod_save_queue($queue);
        pod_save_state($state);
        $out['left'] = count($queue);
        return $out;
    });
}

/**
 * The command-line PHP for the cron job. cPanel hosts (EasyApache) have /usr/local/bin/ea-phpXY for each
 * version; plain "php" there is often a different version or not the CLI at all, so prefer the one that
 * matches the PHP this site runs on.
 */
function pod_cli_php(): string
{
    $ea = '/usr/local/bin/ea-php' . PHP_MAJOR_VERSION . PHP_MINOR_VERSION;
    return @is_file($ea) ? $ea : 'php';
}

/** What the cron job does every minute: sample when due (not in offline mode), then send the queue. */
function pod_tick(): array
{
    $s = pod_settings();
    $state = pod_state();
    $state['last_cron_at'] = time();
    $state['last_cron_php'] = PHP_SAPI === 'cli' ? PHP_BINARY . ' (PHP ' . PHP_VERSION . ')' : 'web URL (PHP ' . PHP_VERSION . ')';
    pod_save_state($state);
    $result = ['sampled' => false, 'flush' => null];
    if (!pod_configured($s)) {
        $result['note'] = 'not linked yet: open the panel and link the device';
        return $result;
    }
    $due = time() - (int) $state['last_sample_at'] >= max(30, (int) $s['interval_sec']) - 5;
    if ($s['mode'] !== 'offline' && $due) {
        $result['sampled'] = pod_sample()['queued'] ?? false;
    }
    if (!$s['hold']) {
        $result['flush'] = pod_flush();
    }
    return $result;
}

/** Links this device to the API with an admin login (used once; the login is not stored). */
function pod_register(string $apiUrl, string $email, string $password, array $device): array
{
    $base = pod_base_url($apiUrl);
    $login = pod_http('POST', "$base/api/v1/auth/login", [], ['email' => $email, 'password' => $password]);
    if ($login['status'] !== 200 || empty($login['body']['accessToken'])) {
        return ['ok' => false, 'text' => 'Login failed: ' . pod_problem($login)];
    }
    $auth = ['Authorization: Bearer ' . $login['body']['accessToken']];
    $reg = pod_http('POST', "$base/api/v1/devices", $auth, $device);
    pod_http('POST', "$base/api/v1/auth/logout", [], ['refreshToken' => $login['body']['refreshToken'] ?? '']);
    if ($reg['status'] === 409) {
        return ['ok' => false, 'text' => "Device {$device['deviceId']} is already registered. In the dashboard open it, press Rotate key, and paste the new key here."];
    }
    if ($reg['status'] !== 201 || empty($reg['body']['apiKey'])) {
        return ['ok' => false, 'text' => 'Registration failed: ' . pod_problem($reg)];
    }
    pod_locked(function () use ($base, $reg, $device) {
        pod_save_settings([
            'api_url' => $base,
            'device_id' => $reg['body']['device']['deviceId'],
            'device_key' => $reg['body']['apiKey'],
            'interval_sec' => (int) ($device['reportingIntervalSec'] ?? 60),
        ]);
        $state = pod_state();
        $state['key_rejected'] = false;
        pod_save_state($state);
    });
    pod_log('ok', "Registered as {$reg['body']['device']['deviceId']} and stored the device key (the admin login was not stored)");
    return ['ok' => true, 'text' => "Registered {$reg['body']['device']['deviceId']}. The key is stored on this device only."];
}
