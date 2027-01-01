<?php
/*
 * Run this every minute with a cPanel cron job. It takes a sample when one is due and sends the queue.
 *   CLI (recommended):  php -q /home/USER/public_html/pod-device/cron.php
 *                       on cPanel use its PHP for the command line, e.g. /usr/local/bin/ea-php83 -q ... (the panel shows it)
 *   URL (if your host has no CLI PHP):  curl -s "https://YOUR-SITE/pod-device/cron.php?token=TOKEN"
 * The panel shows both lines with your real path and token.
 */
declare(strict_types=1);
require __DIR__ . '/lib/device.php';

if (PHP_SAPI !== 'cli') {
    header('Content-Type: text/plain; charset=utf-8');
    header('Cache-Control: no-store');
    $token = (string) ($_GET['token'] ?? '');
    if ($token === '' || !hash_equals(pod_settings()['cron_token'], $token)) {
        http_response_code(403);
        exit("forbidden\n");
    }
}

try {
    $r = pod_tick();
    $f = $r['flush'];
    echo gmdate('Y-m-d H:i:s') . ' UTC ' . ($r['sampled'] ? 'sampled' : 'no sample') .
        ($f ? sprintf(' | sent %d, dropped %d, queued %d%s', $f['sent'], $f['dropped'], $f['left'], $f['stopped'] ? ' | ' . $f['stopped'] : '') : '') .
        (isset($r['note']) ? ' | ' . $r['note'] : '') . "\n";
} catch (Throwable $e) {
    if (PHP_SAPI !== 'cli') {
        http_response_code(500);
    }
    echo 'ERROR: ' . $e->getMessage() . "\n";
    exit(1);
}
