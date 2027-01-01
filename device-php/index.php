<?php
/*
 * POD IoT PHP device - control panel.
 * Link the device to the API, send readings, switch sensor modes, simulate an outage, read the log.
 */
declare(strict_types=1);
require __DIR__ . '/config.php';
require __DIR__ . '/lib/device.php';

if (defined('PANEL_TIMEZONE') && PANEL_TIMEZONE !== '') {
    @date_default_timezone_set(PANEL_TIMEZONE);
}
header('Cache-Control: no-store');
header('X-Frame-Options: DENY');
header('X-Content-Type-Options: nosniff');
header("Content-Security-Policy: default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'");
session_name('poddevice');
session_set_cookie_params(['httponly' => true, 'samesite' => 'Strict', 'secure' => !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off']);
session_start();

function h($v): string
{
    return htmlspecialchars((string) $v, ENT_QUOTES, 'UTF-8');
}
function ago(int $t): string
{
    if (!$t) {
        return 'never';
    }
    $d = time() - $t;
    $when = date('Y-m-d H:i:s', $t);
    if ($d < 90) {
        return "$d s ago <span class=m>($when)</span>";
    }
    if ($d < 5400) {
        return round($d / 60) . " min ago <span class=m>($when)</span>";
    }
    return round($d / 3600, 1) . " h ago <span class=m>($when)</span>";
}
function flash(string $type, string $text): void
{
    $_SESSION['flash'][] = [$type, $text];
}
function back(): void
{
    header('Location: ' . strtok((string) $_SERVER['REQUEST_URI'], '?'), true, 303);
    exit;
}

// ------------------------------------------------------------------ password gate

$passwordOk = strlen(PANEL_PASSWORD) >= 10;
if ($passwordOk && isset($_POST['login'])) {
    if (hash_equals(PANEL_PASSWORD, (string) ($_POST['password'] ?? ''))) {
        session_regenerate_id(true);
        $_SESSION['in'] = true;
        $_SESSION['csrf'] = bin2hex(random_bytes(16));
    } else {
        sleep(2);
        flash('err', 'Wrong password');
    }
    back();
}
if (isset($_GET['logout'])) {
    $_SESSION = [];
    session_destroy();
    header('Location: ' . strtok((string) $_SERVER['REQUEST_URI'], '?'), true, 303);
    exit;
}
$in = $passwordOk && !empty($_SESSION['in']);

// ------------------------------------------------------------------ actions (POST, then redirect)

if ($in && $_SERVER['REQUEST_METHOD'] === 'POST') {
    if (!hash_equals($_SESSION['csrf'] ?? '', (string) ($_POST['csrf'] ?? ''))) {
        flash('err', 'Form expired, try again');
        back();
    }
    $a = (string) ($_POST['action'] ?? '');
    try {
        if ($a === 'send') {
            $s = pod_settings();
            if (!pod_configured($s)) {
                throw new RuntimeException('Link the device to the API first');
            }
            $q = pod_sample();
            $f = $s['hold'] ? null : pod_flush();
            flash($f && !$f['stopped'] ? 'ok' : 'warn', "Sampled {$q['readings']} reading(s). " .
                ($f ? "Sent {$f['sent']} batch(es), {$f['left']} still queued" . ($f['stopped'] ? " - {$f['stopped']}" : '') : 'Outage simulation is ON: kept in the queue, not sent.'));
        } elseif ($a === 'flush') {
            pod_locked(function () {
                $queue = pod_queue();
                foreach ($queue as $i => $b) {
                    $queue[$i]['next_try'] = 0;
                }
                pod_save_queue($queue);
            });
            $f = pod_flush(500);
            flash($f['stopped'] ? 'warn' : 'ok', "Sent {$f['sent']} batch(es), dropped {$f['dropped']}, {$f['left']} left" . ($f['stopped'] ? " - {$f['stopped']}" : ''));
        } elseif ($a === 'test') {
            $s = pod_settings();
            $url = pod_base_url((string) ($_POST['api_url'] ?? $s['api_url']));
            if ($url === '') {
                throw new RuntimeException('Enter the API address first');
            }
            $r = pod_http('GET', "$url/health/ready");
            if ($r['status'] !== 200) {
                flash('err', "API not reachable at $url: " . pod_problem($r));
            } elseif (!pod_configured($s) || pod_base_url($s['api_url']) !== $url) {
                flash('ok', "API reachable: $url answered in {$r['ms']} ms, database up");
            } else {
                $check = pod_check_key($url, $s['device_id'], $s['device_key']);
                flash($check['ok'] ? 'ok' : ($check['ok'] === false ? 'err' : 'warn'), "API reachable: $url answered in {$r['ms']} ms, database up. Device key: {$check['text']}.");
            }
        } elseif ($a === 'mode') {
            $mode = (string) ($_POST['mode'] ?? '');
            if (!isset(pod_modes()[$mode])) {
                throw new RuntimeException('Unknown mode');
            }
            pod_locked(function () use ($mode) {
                pod_save_settings(['mode' => $mode]);
            });
            pod_log('info', "Mode set to $mode");
            flash('ok', pod_modes()[$mode]);
        } elseif ($a === 'hold') {
            $hold = ($_POST['hold'] ?? '') === '1';
            pod_locked(function () use ($hold) {
                pod_save_settings(['hold' => $hold]);
            });
            pod_log('info', $hold ? 'Network outage simulation ON: samples are queued, not sent' : 'Network outage simulation OFF: the queue is sent');
            if (!$hold) {
                $f = pod_flush(500);
                flash('ok', "Outage over: sent {$f['sent']} queued batch(es) with their original times (the API marks old ones as late)" . ($f['stopped'] ? " - {$f['stopped']}" : ''));
            } else {
                flash('ok', 'Outage simulation ON: readings are collected and queued, nothing is sent');
            }
        } elseif ($a === 'register') {
            $device = [
                'deviceId' => strtoupper(trim((string) $_POST['device_id'])),
                'name' => trim((string) $_POST['name']),
                'site' => trim((string) $_POST['site']),
                'reportingIntervalSec' => (int) $_POST['interval_sec'],
                'metadata' => ['model' => 'POD-PHP-Device', 'firmware' => POD_VERSION, 'host' => (string) ($_SERVER['HTTP_HOST'] ?? '')],
                'isTest' => !empty($_POST['is_test']),
            ];
            if (trim((string) ($_POST['location'] ?? '')) !== '') {
                $device['location'] = trim((string) $_POST['location']);
            }
            $r = pod_register((string) $_POST['api_url'], trim((string) $_POST['email']), (string) $_POST['password'], $device);
            flash($r['ok'] ? 'ok' : 'err', $r['text']);
        } elseif ($a === 'link') {
            $key = trim((string) $_POST['device_key']);
            if (!preg_match('/^pod_dk_[A-Za-z0-9]+_[A-Za-z0-9_-]+$/', $key)) {
                throw new RuntimeException('That does not look like a device key (pod_dk_..._...)');
            }
            $apiUrl = pod_base_url((string) $_POST['api_url']);
            $deviceId = strtoupper(trim((string) $_POST['device_id']));
            $check = pod_check_key($apiUrl, $deviceId, $key);
            if ($check['ok'] === false) {
                pod_log('error', "Key NOT saved: {$check['text']}");
                throw new RuntimeException("Key not saved: {$check['text']}.");
            }
            pod_locked(function () use ($key, $apiUrl, $deviceId) {
                pod_save_settings(['api_url' => $apiUrl, 'device_id' => $deviceId, 'device_key' => $key]);
                $state = pod_state();
                $state['key_rejected'] = false;
                pod_save_state($state);
            });
            pod_log('ok', "Device key set by hand: {$check['text']}");
            flash($check['ok'] ? 'ok' : 'warn', $check['ok']
                ? "Saved and checked: {$check['text']}."
                : "Saved, but {$check['text']}. Press \"Test connection\" later.");
        } elseif ($a === 'unlink') {
            pod_locked(function () {
                pod_save_settings(['device_key' => '']);
            });
            pod_log('info', 'Device key removed (unlinked)');
            flash('ok', 'Key removed from this device. The device still exists in the dashboard.');
        } elseif ($a === 'settings') {
            $params = array_values(array_intersect(array_keys(pod_sensors()), (array) ($_POST['parameters'] ?? [])));
            if (!$params) {
                throw new RuntimeException('Choose at least one parameter');
            }
            $interval = (int) $_POST['interval_sec'];
            if (!in_array($interval, [60, 120, 300, 600, 900, 1800, 3600], true)) {
                throw new RuntimeException('Choose an interval from the list');
            }
            pod_locked(function () use ($params, $interval) {
                pod_save_settings([
                    'parameters' => $params,
                    'interval_sec' => $interval,
                    'temp_unit' => ($_POST['temp_unit'] ?? '') === '°F' ? '°F' : '°C',
                ]);
            });
            flash('ok', 'Settings saved. Keep the interval the same as the device\'s reporting interval in the dashboard, or its status will be wrong.');
        } elseif ($a === 'clear_queue') {
            pod_locked(function () {
                pod_save_queue([]);
            });
            pod_log('warn', 'Queue cleared by hand');
            flash('ok', 'Queue cleared');
        } elseif ($a === 'clear_log') {
            pod_write('log', ['lines' => []]);
            flash('ok', 'Log cleared');
        }
    } catch (Throwable $e) {
        flash('err', $e->getMessage());
    }
    back();
}

// ------------------------------------------------------------------ page

$s = $in ? pod_settings() : [];
$state = $in ? pod_state() : [];
$queue = $in ? pod_queue() : [];
$flash = $_SESSION['flash'] ?? [];
unset($_SESSION['flash']);
$csrf = h($_SESSION['csrf'] ?? '');
$form = function (string $action, string $label, string $class = '', array $fields = [], string $confirm = '') use ($csrf): string {
    $hidden = '';
    foreach ($fields as $k => $v) {
        $hidden .= '<input type=hidden name="' . h($k) . '" value="' . h($v) . '">';
    }
    $onsubmit = $confirm ? ' onsubmit="return confirm(\'' . h($confirm) . '\')"' : '';
    return "<form method=post class=inline$onsubmit><input type=hidden name=csrf value=\"$csrf\"><input type=hidden name=action value=\"" . h($action) . "\">$hidden<button class=\"$class\">" . h($label) . '</button></form>';
};
$https = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
$selfUrl = ($https ? 'https' : 'http') . '://' . ($_SERVER['HTTP_HOST'] ?? 'YOUR-SITE') . rtrim(dirname((string) $_SERVER['SCRIPT_NAME']), '/');
?>
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>POD IoT PHP device<?= $in && $s['device_id'] ? ' - ' . h($s['device_id']) : '' ?></title>
<style>
:root{--ink:#1d2733;--m:#66727f;--line:#dde3e9;--blue:#1f6feb;--green:#1a7f37;--amber:#b26b00;--red:#c62828;--purple:#7b3fe4}
*{box-sizing:border-box}body{margin:0;font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#f4f6f8;color:var(--ink)}
header{background:#14202e;color:#fff;padding:10px 20px;display:flex;gap:14px;align-items:center;flex-wrap:wrap}header h1{font-size:17px;margin:0}
header a{color:#c9d4df;margin-left:auto}main{max-width:1150px;margin:0 auto;padding:16px}
.card{background:#fff;border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin-bottom:14px}
.card h2{font-size:13px;margin:0 0 10px;text-transform:uppercase;letter-spacing:.04em;color:var(--m)}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}@media(max-width:900px){.grid{grid-template-columns:1fr}}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--m);font-size:12px;width:34%}
label{display:block;font-size:12px;color:var(--m);margin:8px 0 2px}input,select{width:100%;padding:7px 9px;border:1px solid var(--line);border-radius:6px;font:inherit}
input[type=checkbox]{width:auto}.checks label{display:inline-flex;gap:5px;align-items:center;margin-right:12px;color:var(--ink);font-size:13px}
button{border:1px solid var(--line);background:#fff;border-radius:6px;padding:7px 12px;font:inherit;cursor:pointer}button:hover{border-color:var(--blue)}
button.p{background:var(--blue);border-color:var(--blue);color:#fff}button.d{color:var(--red)}button.on{background:#14202e;color:#fff}
form.inline{display:inline-block;margin:0 6px 6px 0}.row{display:flex;gap:8px;flex-wrap:wrap;align-items:end}.row>label{flex:1 1 160px}
.b{display:inline-block;padding:1px 8px;border-radius:20px;font-size:12px;font-weight:600;color:#fff;background:#6e7781}
.ok{background:var(--green)}.warn{background:var(--amber)}.err{background:var(--red)}.info{background:var(--blue)}.test{background:var(--purple)}
.flash{padding:9px 12px;border-radius:8px;margin-bottom:10px;color:#fff}.m{color:var(--m);font-size:12px}
code,pre{font-family:ui-monospace,Menlo,monospace;font-size:12px}pre{white-space:pre-wrap;word-break:break-all;margin:0;background:#f7f9fb;padding:6px 8px;border-radius:6px}
.narrow{max-width:380px;margin:60px auto}details summary{cursor:pointer;color:var(--blue)}
</style>
</head>
<body>
<header><h1>POD IoT PHP device</h1><?php if ($in): ?><span><?= h($s['device_id'] ?: 'not linked') ?></span><a href="?logout=1">Sign out</a><?php endif ?></header>
<main>
<?php foreach ($flash as [$type, $text]): ?><div class="flash <?= h($type) ?>"><?= h($text) ?></div><?php endforeach ?>

<?php if (!$passwordOk): ?>
  <div class="card narrow"><h2>One step first</h2>
    <p>Open <code>config.php</code> (cPanel → File Manager → Edit), set <code>PANEL_PASSWORD</code> to a password of at least 10 characters, save, and reload this page.</p></div>

<?php elseif (!$in): ?>
  <div class="card narrow"><h2>Sign in to the device panel</h2>
    <form method=post><label>Panel password (from config.php)<input type=password name=password required autofocus></label>
      <p><button class=p name=login value=1>Sign in</button></p></form></div>

<?php else:
    $linked = pod_configured($s);
    $cronAge = $state['last_cron_at'] ? time() - $state['last_cron_at'] : null;
    $next = $queue ? min(array_column($queue, 'next_try')) : 0;
    if (!$linked) {
        $badge = '<span class="b warn">NOT LINKED</span>';
    } elseif ($state['key_rejected']) {
        $badge = '<span class="b err">KEY REFUSED</span>';
    } elseif ($s['mode'] === 'offline') {
        $badge = '<span class="b err">OFFLINE MODE</span>';
    } elseif ($s['hold']) {
        $badge = '<span class="b warn">OUTAGE SIMULATION</span>';
    } else {
        $badge = '<span class="b ok">LINKED</span>';
    }
?>
  <div class="grid">
    <div class="card"><h2>Device status <?= $badge ?></h2>
      <table>
        <tr><th>API</th><td><?= $linked ? h($s['api_url']) : '<span class=m>not set</span>' ?></td></tr>
        <tr><th>Device ID</th><td><b><?= h($s['device_id'] ?: '—') ?></b></td></tr>
        <tr><th>Device key</th><td><?= $s['device_key'] ? '<code>' . h(substr($s['device_key'], 0, 15)) . '…</code> <span class=m>stored on this device only</span>' : '<span class=m>none</span>' ?></td></tr>
        <tr><th>Sensor mode</th><td><?= h(pod_modes()[$s['mode']] ?? $s['mode']) ?></td></tr>
        <tr><th>Reporting every</th><td><?= h($s['interval_sec']) ?> s · parameters: <?= h(implode(', ', $s['parameters'])) ?></td></tr>
        <tr><th>Last sample</th><td><?= ago((int) $state['last_sample_at']) ?> · <?= h($state['samples']) ?> taken</td></tr>
        <tr><th>Last send</th><td><?= ago((int) $state['last_send_at']) ?> · <?= h($state['sent_batches']) ?> batches delivered</td></tr>
        <tr><th>Last result</th><td><?= $state['last_result'] ? '<span class="b ' . ($state['last_result']['ok'] ? 'ok' : 'err') . '">' . ($state['last_result']['ok'] ? 'OK' : 'PROBLEM') . '</span> ' . h($state['last_result']['text']) : '—' ?></td></tr>
        <tr><th>Queue</th><td><?= count($queue) ?> batch(es) waiting<?= $next > time() ? ' · next try ' . h(date('H:i:s', (int) $next)) : '' ?></td></tr>
        <tr><th>Cron job</th><td><?= $cronAge === null ? '<span class="b err">NEVER RAN</span> add the cron job below' : ($cronAge > 180 ? '<span class="b warn">LATE</span> last run ' . ago((int) $state['last_cron_at']) : '<span class="b ok">RUNNING</span> ' . ago((int) $state['last_cron_at'])) ?></td></tr>
      </table>
    </div>

    <div class="card"><h2>Control</h2>
      <p><?= $form('send', 'Send a reading now', 'p') ?><?= $form('flush', 'Send the queue now') ?><?= $form('test', 'Test connection') ?></p>
      <p class=m>Sensor mode (what the sensors will report from the next sample):</p>
      <p><?php foreach (pod_modes() as $k => $label): ?><?= $form('mode', ucfirst($k), $s['mode'] === $k ? 'on' : '', ['mode' => $k]) ?><?php endforeach ?></p>
      <p class=m>Network outage: collect readings but do not send them; turning it off delivers the whole queue (readings keep their original times).</p>
      <p><?= $s['hold'] ? $form('hold', 'End the outage (send the queue)', 'p', ['hold' => '0']) : $form('hold', 'Simulate a network outage', '', ['hold' => '1']) ?></p>
      <p class=m>Try it: <b>Breach</b> → an alert opens in the dashboard · <b>Faulty</b> → readings are quarantined with a reason · <b>Offline</b> → after 2× the interval the device turns STALE, after 5× OFFLINE with an alert; <b>Normal</b> again resolves it.</p>
    </div>
  </div>

  <div class="card"><h2>Link to the API <?= $linked ? '<span class="b ok">linked</span>' : '' ?></h2>
    <div class="grid">
      <div>
        <p><b>A. Register from here</b> with an admin login. The login is used once and not stored; the device stores only its own key.</p>
        <form method=post><input type=hidden name=csrf value="<?= $csrf ?>"><input type=hidden name=action value=register>
          <label>API address<input name=api_url required value="<?= h($s['api_url'] ?: 'https://iot-api.samoney.online') ?>"></label>
          <div class=row><label>Admin email<input name=email type=email required></label><label>Admin password<input name=password type=password required></label></div>
          <div class=row><label>Device ID<input name=device_id required pattern="[A-Za-z0-9][A-Za-z0-9_-]{2,63}" value="POD-PHP-<?= h(strtoupper(substr(bin2hex(random_bytes(2)), 0, 4))) ?>"></label>
            <label>Reporting interval<select name=interval_sec><?php foreach ([60, 120, 300, 600] as $i): ?><option value=<?= $i ?> <?= $i === 60 ? 'selected' : '' ?>><?= $i ?> s</option><?php endforeach ?></select></label></div>
          <div class=row><label>Name<input name=name required value="PHP device on <?= h($_SERVER['HTTP_HOST'] ?? 'shared host') ?>"></label><label>Site<input name=site required value="Lagos Plant A"></label></div>
          <label>Location<input name=location value="cPanel shared host"></label>
          <p class=checks><label><input type=checkbox name=is_test value=1> Test device (TEST label, no notifications)</label></p>
          <button class=p>Register and link</button>
        </form>
      </div>
      <div>
        <p><b>B. Paste a key</b> of a device already registered in the dashboard (Register device, or Rotate key on its page).</p>
        <form method=post><input type=hidden name=csrf value="<?= $csrf ?>"><input type=hidden name=action value=link>
          <label>API address<input name=api_url required value="<?= h($s['api_url'] ?: 'https://iot-api.samoney.online') ?>"></label>
          <label>Device ID<input name=device_id required value="<?= h($s['device_id']) ?>"></label>
          <label>Device key<input name=device_key required placeholder="pod_dk_..." autocomplete=off></label>
          <p><button>Save key</button></p>
        </form>
        <?php if ($s['device_key']): ?><p><?= $form('unlink', 'Remove the key from this device', 'd', [], 'Remove the key? The device stops sending until a key is set again.') ?></p><?php endif ?>
        <p class=m>How a real device gets linked: an admin registers it in the dashboard (or through the API), the installer puts the one-time key and the API address on the device, and from then on the device authenticates every request with the header <code>X-Device-Key</code>. The API never sends the key again; a lost key is replaced with Rotate key.</p>
      </div>
    </div>
  </div>

  <div class="grid">
    <div class="card"><h2>Settings</h2>
      <form method=post><input type=hidden name=csrf value="<?= $csrf ?>"><input type=hidden name=action value=settings>
        <div class=row>
          <label>Sample every<select name=interval_sec><?php foreach ([60, 120, 300, 600, 900, 1800, 3600] as $i): ?><option value=<?= $i ?> <?= (int) $s['interval_sec'] === $i ? 'selected' : '' ?>><?= $i < 3600 ? ($i / 60) . ' min' : '1 h' ?></option><?php endforeach ?></select></label>
          <label>Temperature unit sent<select name=temp_unit><option <?= $s['temp_unit'] === '°C' ? 'selected' : '' ?>>°C</option><option <?= $s['temp_unit'] === '°F' ? 'selected' : '' ?>>°F</option></select></label>
        </div>
        <p class=checks><?php foreach (pod_sensors() as $name => $d): ?><label><input type=checkbox name="parameters[]" value="<?= h($name) ?>" <?= in_array($name, $s['parameters'], true) ? 'checked' : '' ?>> <?= h($name) ?> <span class=m><?= h($d['unit']) ?></span></label><?php endforeach ?></p>
        <button>Save settings</button>
      </form>
    </div>
    <div class="card"><h2>Cron job (sends on schedule)</h2>
      <p>cPanel → <b>Cron Jobs</b> → Common settings: <b>Once per minute</b> → Command:</p>
      <pre><?= h(pod_cli_php()) ?> -q <?= h(__DIR__) ?>/cron.php &gt;/dev/null 2&gt;&amp;1</pre>
      <?php if (pod_cli_php() !== 'php'): ?><p class=m>This is cPanel's PHP <?= h(PHP_MAJOR_VERSION . '.' . PHP_MINOR_VERSION) ?> for the command line (the same version as this site). Plain <code>php -q ...</code> may be another version or not run at all from cron.</p><?php endif ?>
      <?php if (!empty($state['last_cron_php'])): ?><p class=m>The cron job last ran with: <b><?= h($state['last_cron_php']) ?></b>. Keep only ONE cron job for this device.</p><?php endif ?>
      <p class=m>If your host has no command-line PHP, use the URL form instead (keep the token private):</p>
      <pre>curl -s "<?= h($selfUrl) ?>/cron.php?token=<?= h($s['cron_token']) ?>" &gt;/dev/null</pre>
      <p class=m>Without the cron job the device only sends when you press a button here (like a device that is switched off).</p>
    </div>
  </div>

  <div class="card"><h2>Queue (<?= count($queue) ?>) <?= $queue ? $form('clear_queue', 'Clear queue', 'd', [], 'Delete the queued readings? They will never reach the API.') : '' ?></h2>
    <?php if ($queue): ?><table><tr><th>Idempotency-Key</th><th>Taken</th><th>Readings</th><th>Tries</th><th>Next try</th></tr>
      <?php foreach (array_slice($queue, 0, 15) as $b): ?><tr><td><code><?= h($b['id']) ?></code></td><td><?= h(date('H:i:s', (int) $b['created_at'])) ?></td>
        <td><?= count($b['body']['readings']) ?></td><td><?= h($b['attempts']) ?></td><td><?= $b['next_try'] > time() ? h(date('H:i:s', (int) $b['next_try'])) : 'now' ?></td></tr><?php endforeach ?>
    </table><?= count($queue) > 15 ? '<p class=m>… and ' . (count($queue) - 15) . ' more</p>' : '' ?>
    <?php else: ?><p class=m>Empty: everything was delivered.</p><?php endif ?>
  </div>

  <div class="card"><h2>Log <a href="" class=m>refresh</a> <?= $form('clear_log', 'Clear log', 'd') ?></h2>
    <table><tr><th style="width:150px">UTC</th><th style="width:70px"></th><th style="width:auto">What happened</th></tr>
    <?php foreach (pod_log_lines(60) as $l): ?><tr><td class=m><?= h($l['at']) ?></td><td><span class="b <?= h($l['level']) ?>"><?= h(strtoupper($l['level'])) ?></span></td>
      <td><?= h($l['message']) ?><?php if (!empty($l['extra'])): ?><details><summary>details</summary><pre><?= h(json_encode($l['extra'], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)) ?></pre></details><?php endif ?></td></tr><?php endforeach ?>
    </table>
  </div>
  <p class=m>POD IoT PHP device <?= POD_VERSION ?> · PHP <?= h(PHP_VERSION) ?> · <?= function_exists('curl_init') ? 'cURL' : 'streams (no cURL)' ?> · times in <?= h(date_default_timezone_get()) ?>, the device sends UTC</p>
<?php endif ?>
</main>
</body>
</html>
