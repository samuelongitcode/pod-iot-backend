import { checkTarget } from '../../src/notifications/channel-target';
import { backoffSeconds } from '../../src/notifications/notification-dispatcher.service';
import { renderMessage } from '../../src/notifications/senders/sender.types';

describe('notification channel targets', () => {
  it('requires public https webhooks unless insecure webhooks are allowed', () => {
    expect(checkTarget('WEBHOOK', 'https://hooks.example.com/x', false)).toEqual({ target: 'https://hooks.example.com/x' });
    expect(checkTarget('WEBHOOK', 'http://hooks.example.com/x', false).error).toMatch(/https/);
    expect(checkTarget('WEBHOOK', 'not a url', false).error).toMatch(/valid URL/);
    expect(checkTarget('WEBHOOK', 'https://user:pw@hooks.example.com', false).error).toMatch(/credentials/);
    for (const host of ['localhost', '127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '[::1]', 'db.internal']) {
      expect(checkTarget('WEBHOOK', `https://${host}/x`, false).error).toMatch(/private/);
    }
    expect(checkTarget('WEBHOOK', 'http://127.0.0.1:9000/x', true).target).toBe('http://127.0.0.1:9000/x');
  });

  it('normalises e-mail addresses and E.164 phone numbers', () => {
    expect(checkTarget('EMAIL', ' Ops@Example.com ', false)).toEqual({ target: 'ops@example.com' });
    expect(checkTarget('EMAIL', 'ops@', false).error).toBeDefined();
    expect(checkTarget('SMS', '+234 801-234-5678', false)).toEqual({ target: '+2348012345678' });
    expect(checkTarget('WHATSAPP', '08012345678', false).error).toMatch(/E\.164/);
  });
});

describe('notification delivery helpers', () => {
  it('backs off exponentially with a 1 hour cap', () => {
    expect(backoffSeconds(1, 0.5)).toBe(30);
    expect(backoffSeconds(2, 0.5)).toBe(60);
    expect(backoffSeconds(5, 0.5)).toBe(480);
    expect(backoffSeconds(20, 0.5)).toBe(3600);
    expect(backoffSeconds(1, 0)).toBe(24);
    expect(backoffSeconds(1, 1)).toBe(36);
  });

  it('renders short texts for e-mail, SMS and WhatsApp', () => {
    const msg = renderMessage('OPENED', {
      alert: {
        severity: 'CRITICAL',
        type: 'THRESHOLD',
        parameter: 'temperature',
        message: 'Temperature high: temperature = 41 (> 35)',
        openedAt: '2026-12-23T10:00:00Z',
      },
      device: { deviceId: 'POD-LOOP-001', name: 'Loop 1', site: 'Lagos' },
    });
    expect(msg.subject).toBe('[POD IoT] CRITICAL: POD-LOOP-001 temperature');
    expect(msg.text).toContain('Temperature high');
    expect(
      renderMessage('RESOLVED', { alert: { type: 'OFFLINE', resolvedReason: 'device reported again' }, device: { deviceId: 'X' } }).subject,
    ).toBe('[POD IoT] RESOLVED: X offline');
  });
});
