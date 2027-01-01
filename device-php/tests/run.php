<?php
// Tests of the device logic against the fake API: php tests/run.php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

$tmp = sys_get_temp_dir() . '/pod-php-test-' . getmypid();
@mkdir("$tmp/data", 0700, true);
@mkdir("$tmp/fake", 0700, true);
putenv("POD_DATA_DIR=$tmp/data");
putenv("FAKE_DIR=$tmp/fake");
$port = 18000 + getmypid() % 1000;
$server = proc_open([PHP_BINARY, '-S', "127.0.0.1:$port", __DIR__ . '/fake-api.php'], [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes, null, ['FAKE_DIR' => "$tmp/fake"]);
for ($i = 0; $i < 50 && !@fsockopen('127.0.0.1', $port); $i++) usleep(100000);

require __DIR__ . '/../lib/device.php';
$failed = 0;
function check(string $name, bool $ok, string $info = ''): void {
    global $failed;
    echo ($ok ? "  ok   " : "  FAIL ") . $name . ($ok || $info === '' ? '' : " -> $info") . "\n";
    if (!$ok) $failed++;
}
function mode(string $m): void { file_put_contents(getenv('FAKE_DIR') . '/mode', $m); }
function requests(): array { return array_map(fn($l) => json_decode($l, true), file(getenv('FAKE_DIR') . '/requests.log', FILE_IGNORE_NEW_LINES) ?: []); }
function due(): void { $q = pod_queue(); foreach ($q as $i => $b) $q[$i]['next_try'] = 0; pod_save_queue($q); }
$api = "http://127.0.0.1:$port";

echo "POD PHP device tests\n";
check('not linked: tick does nothing', isset(pod_tick()['note']));

$r = pod_register("$api/api/v1/", 'a@b.c', 'wrong', ['deviceId' => 'POD-PHP-1', 'name' => 'x', 'site' => 'y', 'reportingIntervalSec' => 60]);
check('register with a wrong admin password fails', !$r['ok'] && strpos($r['text'], 'Login failed') !== false, $r['text']);
$r = pod_register("$api/", 'a@b.c', 'right', ['deviceId' => 'POD-TAKEN', 'name' => 'x', 'site' => 'y', 'reportingIntervalSec' => 60]);
check('register an existing id explains Rotate key', !$r['ok'] && strpos($r['text'], 'Rotate key') !== false, $r['text']);
$r = pod_register("$api/api/v1", 'a@b.c', 'right', ['deviceId' => 'pod-php-1', 'name' => 'x', 'site' => 'y', 'reportingIntervalSec' => 60]);
$s = pod_settings();
check('register stores api url, id and key (not the login)', $r['ok'] && $s['api_url'] === $api && $s['device_id'] === 'POD-PHP-1' && $s['device_key'] === 'pod_dk_abcd1234_secretsecret', json_encode($r));
check('the admin password is not stored anywhere', strpos(implode('', array_map('file_get_contents', glob("$tmp/data/*.php"))), 'right"') === false);
check('data files cannot be read over the web', strpos((string) file_get_contents("$tmp/data/settings.php"), "<?php exit; ?>\n") === 0);

mode('ok');
$t = pod_tick();
$req = requests();
$last = end($req);
check('tick samples and sends 5 readings with key + Idempotency-Key', $t['sampled'] && $t['flush']['sent'] === 1 && $last['n'] === 5 && $last['key'] && preg_match('/^[0-9a-f-]{36}$/', (string) $last['idem']), json_encode($t));
check('readings are UTC ISO timestamps with milliseconds', (bool) preg_match('/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/', $last['body']['readings'][0]['recordedAt']));
$a = pod_sample(); $b = pod_sample(); $q = pod_queue();
check('two samples in the same second get different times', $q[0]['body']['readings'][0]['recordedAt'] !== $q[1]['body']['readings'][0]['recordedAt']);
pod_save_queue([]);
$t = pod_tick();
check('no second sample before the interval', !$t['sampled'] && $t['flush']['sent'] === 0);

mode('down');
pod_sample();
$f = pod_flush();
$q = pod_queue();
check('API down: batch stays queued with backoff', $f['sent'] === 0 && count($q) === 1 && $q[0]['attempts'] === 1 && $q[0]['next_try'] > time() + 20, json_encode($f));
pod_sample();
$f = pod_flush();
check('while waiting, nothing is retried early', $f['sent'] === 0 && strpos($f['stopped'], 'waiting') === 0 && count(pod_queue()) === 2, json_encode($f));
$idem = pod_queue()[0]['id'];
mode('ok');
due();
$f = pod_flush();
$idems = array_column(requests(), 'idem');
check('API back: whole queue delivered in order', $f['sent'] === 2 && $f['left'] === 0, json_encode($f));
check('retry used the same Idempotency-Key', count(array_keys($idems, $idem)) === 2);

// lost response: the API stored it but the device did not hear back -> replay
pod_sample();
$q = pod_queue();
pod_flush();
pod_save_queue($q);                   // pretend the response never arrived
pod_flush();
$log = pod_log_lines(1)[0]['message'];
check('resend after a lost response is recognised as a replay', strpos($log, 'REPLAYED') !== false, $log);

mode('ratelimit');
pod_sample();
$f = pod_flush();
$q = pod_queue();
check('HTTP 429 waits for Retry-After', count($q) === 1 && $q[0]['next_try'] >= time() + 6 && $q[0]['next_try'] <= time() + 8, json_encode($q[0]));
mode('reject');
due();
$f = pod_flush();
check('HTTP 422 drops the batch and logs why', $f['dropped'] === 1 && count(pod_queue()) === 0 && strpos(pod_log_lines(1)[0]['message'], 'Invalid telemetry envelope') !== false);

mode('ok');
pod_save_settings(['mode' => 'breach']);
pod_sample();
$b = pod_queue()[0]['body']['readings'];
$ph = array_values(array_filter($b, fn($r) => $r['parameter'] === 'ph'))[0]['value'];
check('breach mode sends pH above 8.5', $ph >= 9.2);
pod_flush();
pod_save_settings(['mode' => 'faulty', 'temp_unit' => '°F']);
pod_sample();
$f = pod_flush();
$req = requests();
$last = end($req);
$temp = array_values(array_filter($last['body']['readings'], fn($r) => $r['parameter'] === 'temperature'))[0];
check('faulty mode: 2 readings quarantined', strpos(pod_log_lines(1)[0]['message'], 'quarantined 2') !== false, pod_log_lines(1)[0]['message']);
check('°F setting sends Fahrenheit', $temp['unit'] === '°F' && $temp['value'] > 70);
pod_save_settings(['mode' => 'offline', 'temp_unit' => '°C']);
$st = pod_state(); $st['last_sample_at'] = 0; pod_save_state($st);
check('offline mode takes no samples', pod_tick()['sampled'] === false);

pod_save_settings(['mode' => 'normal', 'hold' => true]);
$st = pod_state(); $st['last_sample_at'] = 0; pod_save_state($st);
$t = pod_tick();
check('outage simulation queues without sending', $t['sampled'] && $t['flush'] === null && count(pod_queue()) === 1);
pod_save_settings(['hold' => false]);

pod_save_settings(['device_key' => 'pod_dk_revoked00_nope']);
$f = pod_flush();
check('revoked key: stops, keeps the data, flags it', strpos($f['stopped'], 'refused') !== false && count(pod_queue()) === 1 && pod_state()['key_rejected'] === true, json_encode($f));
$f = pod_flush();
check('no more requests until a new key is set', strpos($f['stopped'], 'set a new key') !== false);
pod_save_settings(['device_key' => 'pod_dk_abcd1234_secretsecret']);
$st = pod_state(); $st['key_rejected'] = false; pod_save_state($st);
check('new key: queued data delivered', pod_flush()['sent'] === 1);

$good = 'pod_dk_abcd1234_secretsecret';
$c = pod_check_key($api, 'POD-PHP-1', $good);
$req = requests();
$last = end($req);
check('key check: right key is accepted, sends an EMPTY batch (no data stored)', $c['ok'] === true && $last['body']['readings'] === [], json_encode($c));
$c = pod_check_key($api, 'POD-OTHER', $good);
check('key check: key of another device is refused (403)', $c['ok'] === false && strpos($c['text'], 'ANOTHER device') !== false, json_encode($c));
$c = pod_check_key($api, 'POD-PHP-1', 'pod_dk_wrong000_nope');
check('key check: unknown key is refused (401)', $c['ok'] === false && strpos($c['text'], 'does not accept') !== false, json_encode($c));
mode('down');
$c = pod_check_key($api, 'POD-PHP-1', $good);
check('key check: API down = could not check (not a refusal)', $c['ok'] === null, json_encode($c));
mode('ok');

$out = shell_exec(escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg(__DIR__ . '/../cron.php') . ' 2>&1');
check('cron.php runs from the command line', strpos((string) $out, 'UTC') !== false, (string) $out);
check('cron run records which PHP ran it', strpos(pod_state()['last_cron_php'], PHP_VERSION) !== false, pod_state()['last_cron_php']);
check('cron command: ea-phpXY on cPanel, else php', pod_cli_php() === (is_file('/usr/local/bin/ea-php' . PHP_MAJOR_VERSION . PHP_MINOR_VERSION) ? '/usr/local/bin/ea-php' . PHP_MAJOR_VERSION . PHP_MINOR_VERSION : 'php'));

proc_terminate($server);
exec('rm -rf ' . escapeshellarg($tmp));
echo $failed ? "$failed FAILED\n" : "all passed\n";
exit($failed ? 1 : 0);
