// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BridgeTransport } from '../../electron/preload/bridge.ts';
import type { InvokeMessage, MainToRenderer } from '../../electron/shell/bridge-messages.ts';

const bridge = vi.hoisted(() => ({ transport: null as BridgeTransport | null }));
vi.mock('../../electron/preload/bridge.ts', () => ({
  installTauriBridge: (transport: BridgeTransport) => {
    bridge.transport = transport;
  },
}));
import { bootstrapWebClient } from '../client/bootstrap.ts';

class FakeSocket extends EventTarget {
  static readonly OPEN = 1;
  static readonly CONNECTING = 0;
  static instances: FakeSocket[] = [];
  readyState = 0;
  sent: InvokeMessage[] = [];
  constructor(_url: string) {
    super();
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data) as InvokeMessage);
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }
}

function invoke(callback: number, cmd: string, args: unknown = {}): InvokeMessage {
  return {
    type: 'invoke',
    callback,
    error: callback + 1,
    cmd,
    headers: {},
    payload: { contentType: 'application/json', data: JSON.stringify(args) },
  };
}

let frame: HTMLIFrameElement;

beforeEach(() => {
  frame = document.createElement('iframe');
  document.body.appendChild(frame);
  vi.stubGlobal('window', frame.contentWindow!);
  vi.stubGlobal('document', frame.contentDocument!);
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  FakeSocket.instances = [];
  bridge.transport = null;
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  frame.remove();
});

it('does not time out queued invokes or resolve __DS_WEBUI_AUTH_READY__ while user is on login form > 15s, then flushes on login', async () => {
  const fetchMock = vi.fn().mockImplementation((url: string) => {
    if (url === '/api/auth/me') {
      return Promise.resolve({ status: 401, ok: false });
    }
    if (url === '/api/auth/login') {
      return Promise.resolve({ status: 200, ok: true });
    }
    return Promise.resolve({ status: 200, ok: true });
  });
  vi.stubGlobal('fetch', fetchMock);

  const client = bootstrapWebClient();
  const authReadyGlobal = (window as unknown as { __DS_WEBUI_AUTH_READY__?: Promise<void> }).__DS_WEBUI_AUTH_READY__;
  expect(authReadyGlobal).toBe(client.authReady);

  let authResolved = false;
  void client.authReady.then(() => {
    authResolved = true;
  });

  const results: MainToRenderer[] = [];
  bridge.transport!.subscribe((message) => results.push(message));

  // Wait for /api/auth/me 401 to render the login form.
  await vi.waitFor(() => expect(document.querySelector('#ds-web-login-form')).not.toBeNull());
  expect(FakeSocket.instances).toHaveLength(0);
  expect(authResolved).toBe(false);

  // Queue an invoke while still waiting for the user to type credentials.
  bridge.transport!.send(invoke(100, 'data_governance_get_maintenance_status'));

  // Simulate user taking 45 seconds (> 15s OUTBOUND_QUEUE_TIMEOUT_MS and > 30s maintenance timeout) on the login page.
  await vi.advanceTimersByTimeAsync(45_000);
  expect(results).toHaveLength(0);
  expect(authResolved).toBe(false);
  expect(FakeSocket.instances).toHaveLength(0);

  // User submits username + password.
  const userInput = document.querySelector<HTMLInputElement>('#ds-web-username-input')!;
  const passInput = document.querySelector<HTMLInputElement>('#ds-web-password-input')!;
  userInput.value = 'student1';
  passInput.value = 'secret';
  document.querySelector('#ds-web-login-form')!.dispatchEvent(new Event('submit', { cancelable: true }));

  await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
  await client.authReady;
  expect(authResolved).toBe(true);
  expect(results).toHaveLength(0);

  // WebSocket opens and flushes the queued command without rejecting it as expired.
  FakeSocket.instances[0]!.open();
  expect(results).toHaveLength(0);
  expect(FakeSocket.instances[0]!.sent).toHaveLength(1);
  expect(FakeSocket.instances[0]!.sent[0]!.cmd).toBe('data_governance_get_maintenance_status');
});

it('arms the 15s outbound queue timeout once authentication completes if WebSocket never opens', async () => {
  const fetchMock = vi.fn().mockImplementation((url: string) => {
    if (url === '/api/auth/me') {
      return Promise.resolve({ status: 401, ok: false });
    }
    if (url === '/api/auth/login') {
      return Promise.resolve({ status: 200, ok: true });
    }
    return Promise.resolve({ status: 200, ok: true });
  });
  vi.stubGlobal('fetch', fetchMock);

  const client = bootstrapWebClient();
  const results: MainToRenderer[] = [];
  bridge.transport!.subscribe((message) => results.push(message));

  await vi.waitFor(() => expect(document.querySelector('#ds-web-login-form')).not.toBeNull());
  bridge.transport!.send(invoke(200, 'data_governance_get_maintenance_status'));

  // 30s on login screen -> still not timed out.
  await vi.advanceTimersByTimeAsync(30_000);
  expect(results).toHaveLength(0);

  // Login succeeds -> WS is created, 15s timer starts now.
  const userInput = document.querySelector<HTMLInputElement>('#ds-web-username-input')!;
  const passInput = document.querySelector<HTMLInputElement>('#ds-web-password-input')!;
  userInput.value = 'student1';
  passInput.value = 'secret';
  document.querySelector('#ds-web-login-form')!.dispatchEvent(new Event('submit', { cancelable: true }));

  await client.authReady;
  expect(FakeSocket.instances).toHaveLength(1);

  // 14s after login -> still waiting.
  await vi.advanceTimersByTimeAsync(14_000);
  expect(results).toHaveLength(0);

  // 15s after login -> now times out because WS failed to open.
  await vi.advanceTimersByTimeAsync(1_500);
  expect(results).toEqual([
    expect.objectContaining({
      type: 'result',
      callbackId: 201,
      otherId: 200,
    }),
  ]);
});
