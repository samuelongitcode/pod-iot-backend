<?php
// Fake POD IoT API for the tests (php -S 127.0.0.1:PORT fake-api.php). Behaviour set in $FAKE_DIR/mode.
$dir = getenv('FAKE_DIR');
$mode = trim((string) @file_get_contents("$dir/mode")) ?: 'ok';
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
header('Content-Type: application/json');
$body = json_decode((string) file_get_contents('php://input'), true);
file_put_contents("$dir/requests.log", json_encode([
    'path' => $path, 'key' => $_SERVER['HTTP_X_DEVICE_KEY'] ?? null, 'idem' => $_SERVER['HTTP_IDEMPOTENCY_KEY'] ?? null,
    'n' => isset($body['readings']) ? count($body['readings']) : null, 'body' => $body, 'mode' => $mode,
]) . "\n", FILE_APPEND);

if ($path === '/health/ready') { echo '{"status":"ok","database":"up"}'; exit; }
if ($path === '/api/v1/auth/login') {
    if (($body['password'] ?? '') !== 'right') { http_response_code(401); echo '{"detail":"Invalid email or password"}'; exit; }
    echo '{"accessToken":"at","refreshToken":"rt"}'; exit;
}
if ($path === '/api/v1/auth/logout') { http_response_code(204); exit; }
if ($path === '/api/v1/devices' && ($_SERVER['HTTP_AUTHORIZATION'] ?? '') === 'Bearer at') {
    if (($body['deviceId'] ?? '') === 'POD-TAKEN') { http_response_code(409); echo '{"detail":"exists"}'; exit; }
    http_response_code(201);
    echo json_encode(['device' => ['deviceId' => strtoupper($body['deviceId'])], 'apiKey' => 'pod_dk_abcd1234_secretsecret']); exit;
}
if (preg_match('#^/api/v1/devices/([^/]+)/telemetry$#', $path, $m)) {
    if (($_SERVER['HTTP_X_DEVICE_KEY'] ?? '') !== 'pod_dk_abcd1234_secretsecret') { http_response_code(401); echo '{"detail":"Invalid device key"}'; exit; }
    if ($m[1] === 'POD-OTHER') { http_response_code(403); echo '{"detail":"This key is not allowed to submit telemetry for this device"}'; exit; }
    if ($mode === 'down') { http_response_code(503); echo '{"detail":"down"}'; exit; }
    if (empty($body['readings'])) { http_response_code(422); echo '{"detail":"Invalid telemetry envelope"}'; exit; }
    if ($mode === 'ratelimit') { http_response_code(429); header('Retry-After: 7'); echo '{"detail":"slow down"}'; exit; }
    if ($mode === 'reject') { http_response_code(422); echo '{"detail":"Invalid telemetry envelope","errors":[{"field":"body","messages":["bad"]}]}'; exit; }
    $seen = "$dir/idem-" . preg_replace('/[^a-f0-9-]/', '', $_SERVER['HTTP_IDEMPOTENCY_KEY'] ?? 'none');
    if (is_file($seen)) { header('Idempotent-Replayed: true'); echo file_get_contents($seen); exit; }
    $q = 0;
    foreach ($body['readings'] as $r) { if (($r['parameter'] === 'ph' && $r['value'] > 14) || $r['unit'] === 'furlongs') $q++; }
    $resp = json_encode(['accepted' => count($body['readings']) - $q, 'duplicates' => 0, 'quarantined' => $q]);
    file_put_contents($seen, $resp);
    echo $resp; exit;
}
http_response_code(404); echo '{"detail":"not found"}';
