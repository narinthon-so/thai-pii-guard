import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createMockUpstreamFetch } from './helpers/mockUpstream.js';

function createMemoryLogStream() {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk.toString());
      callback();
    },
  });
  return {
    stream,
    getText: () => chunks.join(''),
  };
}

describe('end-to-end proxy with real Thai/EN detectors and masker', () => {
  it('masks all Thai PII types before upstream, restores reply, and keeps logs zero-PII', async () => {
    const logs = createMemoryLogStream();
    const { fetchImpl, capturedBodies } = createMockUpstreamFetch({ mode: 'echo' });

    const app = buildApp({
      config: {
        upstreamBaseUrl: 'http://mock.upstream/v1',
        upstreamApiKey: 'sk-test-secret-key',
        primaryModel: 'openai/gpt-4o-mini',
        fallbackModel: 'anthropic/claude-3.5-haiku',
        logLevel: 'info',
        prettyLogs: false,
      },
      fetchImpl,
      logDestination: logs.stream,
    });

    const rawThaiId = '1-1007-01234-56-1';
    const rawLaser = 'ME0-1234567-89';
    const rawPhone = '089-123-4567';
    const rawBank = '123-4-56789-0';
    const rawEmail = 'somchai@demo.co.th';
    const fakeOrder = '9999999999999'; // fails Mod-11 checksum

    const userPrompt =
      `ลูกค้าเลขบัตร ${rawThaiId} เลเซอร์ ${rawLaser} โทร ${rawPhone} ` +
      `โอนเข้าบัญชี กสิกร ${rawBank} อีเมล ${rawEmail} (order ${fakeOrder})`;

    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        messages: [{ role: 'user', content: userPrompt }],
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['x-pii-guard-entities']).toBe('5');
    expect(res.headers['x-pii-guard-fallback']).toBe('false');
    expect(res.headers['x-pii-guard-output-check']).toBe('pass');

    // Upstream must NEVER see raw PII, but order ID must stay intact
    expect(capturedBodies).toHaveLength(1);
    const upstreamJson = JSON.stringify(capturedBodies[0]);
    for (const secret of [rawThaiId, rawLaser, rawPhone, rawBank, rawEmail]) {
      expect(upstreamJson).not.toContain(secret);
    }
    expect(upstreamJson).toContain('<THAI_ID_1>');
    expect(upstreamJson).toContain('<THAI_LASER_CODE_1>');
    expect(upstreamJson).toContain('<PHONE_1>');
    expect(upstreamJson).toContain('<BANK_ACCT_1>');
    expect(upstreamJson).toContain('<EMAIL_1>');
    expect(upstreamJson).toContain(fakeOrder);

    // Caller receives restored values
    const body = res.json();
    const reply = body.choices[0].message.content as string;
    for (const secret of [rawThaiId, rawLaser, rawPhone, rawBank, rawEmail, fakeOrder]) {
      expect(reply).toContain(secret);
    }

    // Logs must NEVER contain any raw PII or API key
    const logOutput = logs.getText();
    for (const secret of [rawThaiId, rawLaser, rawPhone, rawBank, rawEmail, 'sk-test-secret-key']) {
      expect(logOutput).not.toContain(secret);
    }
    expect(logOutput).toContain('pii_guard_request');
    await app.close();
  });

  it('triggers fallback on primary 503 and still restores real Thai PII cleanly', async () => {
    const { fetchImpl, capturedBodies } = createMockUpstreamFetch({
      mode: 'echo',
      script: [{ status: 503 }],
    });

    const app = buildApp({
      config: {
        upstreamBaseUrl: 'http://mock.upstream/v1',
        upstreamApiKey: 'sk-test',
        primaryModel: 'openai/gpt-4o-mini',
        fallbackModel: 'anthropic/claude-3.5-haiku',
        logLevel: 'silent',
      },
      fetchImpl,
    });

    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        messages: [{ role: 'user', content: 'ติดต่อ 091-234-5678 บัญชี SCB 111-2-33344-5' }],
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['x-pii-guard-fallback']).toBe('true');
    expect(capturedBodies).toHaveLength(2);
    expect(capturedBodies[0]).toMatchObject({ model: 'openai/gpt-4o-mini' });
    expect(capturedBodies[1]).toMatchObject({ model: 'anthropic/claude-3.5-haiku' });

    const reply = res.json().choices[0].message.content as string;
    expect(reply).toContain('091-234-5678');
    expect(reply).toContain('111-2-33344-5');
    await app.close();
  });

  it('masks PII in optional message.name and top-level user fields', async () => {
    const { fetchImpl, capturedBodies } = createMockUpstreamFetch({ mode: 'echo' });
    const app = buildApp({
      config: {
        upstreamBaseUrl: 'http://mock.upstream/v1',
        upstreamApiKey: 'sk-test',
        primaryModel: 'openai/gpt-4o-mini',
        logLevel: 'silent',
      },
      fetchImpl,
    });

    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        user: 'customer@demo.co.th',
        messages: [
          { role: 'user', name: '089-123-4567', content: 'สวัสดีครับ' },
        ],
      },
    });

    expect(res.statusCode).toBe(200);
    const upstreamJson = JSON.stringify(capturedBodies[0]);
    expect(upstreamJson).not.toContain('customer@demo.co.th');
    expect(upstreamJson).not.toContain('089-123-4567');
    expect(upstreamJson).toContain('<EMAIL_1>');
    expect(upstreamJson).toContain('<PHONE_1>');
    await app.close();
  });
});
