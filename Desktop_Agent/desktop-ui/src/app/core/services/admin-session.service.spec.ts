import { TestBed } from '@angular/core/testing';
import {
  HttpClient,
  provideHttpClient,
  withInterceptors
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';

import { AdminSessionService } from './admin-session.service';
import { adminAuthInterceptor } from '../interceptors/admin-auth.interceptor';

const STORAGE_KEY = 'adc.desktopUi.adminSession';
const CODE = 'A'.repeat(43);
const TOKEN = 'T'.repeat(43);

describe('AdminSessionService + adminAuthInterceptor', () => {
  let service: AdminSessionService;
  let http: HttpClient;
  let backend: HttpTestingController;
  let originalUrl: string;

  beforeEach(() => {
    originalUrl = window.location.pathname + window.location.search + window.location.hash;
    sessionStorage.removeItem(STORAGE_KEY);

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([adminAuthInterceptor])),
        provideHttpClientTesting()
      ]
    });

    service = TestBed.inject(AdminSessionService);
    http = TestBed.inject(HttpClient);
    backend = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    backend.verify();
    sessionStorage.removeItem(STORAGE_KEY);
    window.history.replaceState(window.history.state, '', originalUrl);
  });

  async function signInWithLaunchCode(): Promise<void> {
    window.history.replaceState(window.history.state, '', `${window.location.pathname}#adc-launch=${CODE}`);
    const pending = service.initialize();

    const exchange = backend.expectOne('/local-auth/session');
    expect(exchange.request.method).toBe('POST');
    expect(exchange.request.body).toEqual({ code: CODE });
    expect(exchange.request.headers.has('Authorization')).toBeFalse();
    exchange.flush({ success: true, data: { token: TOKEN, expiresAt: '', idleTimeoutMs: 1 } });

    await pending;
  }

  it('starts signed out when there is no launch code or stored session', async () => {
    await service.initialize();
    expect(service.state()).toBe('missing');
    expect(service.getToken()).toBeNull();
  });

  it('exchanges the launch code and removes it from the address bar', async () => {
    await signInWithLaunchCode();

    expect(service.state()).toBe('authenticated');
    expect(service.getToken()).toBe(TOKEN);
    expect(window.location.hash).not.toContain('adc-launch');
    expect(sessionStorage.getItem(STORAGE_KEY)).toBe(TOKEN);
  });

  it('reports an error when the agent rejects the launch code', async () => {
    window.history.replaceState(window.history.state, '', `${window.location.pathname}#adc-launch=${CODE}`);
    const pending = service.initialize();

    backend.expectOne('/local-auth/session').flush(
      { success: false, message: 'Sign-in link is invalid or expired.' },
      { status: 401, statusText: 'Unauthorized' }
    );
    await pending;

    expect(service.state()).toBe('error');
    expect(service.getToken()).toBeNull();
    expect(service.message()).toContain('invalid or expired');
    expect(window.location.hash).not.toContain('adc-launch');
  });

  it('attaches the session token to same-origin agent requests only', async () => {
    await signInWithLaunchCode();

    http.get('/admin/devices').subscribe();
    const local = backend.expectOne('/admin/devices');
    expect(local.request.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    local.flush({ success: true });

    http.get('https://example.com/data').subscribe();
    const external = backend.expectOne('https://example.com/data');
    expect(external.request.headers.has('Authorization')).toBeFalse();
    external.flush({});

    http.get('//example.com/data').subscribe();
    const protocolRelative = backend.expectOne('//example.com/data');
    expect(protocolRelative.request.headers.has('Authorization')).toBeFalse();
    protocolRelative.flush({});
  });

  it('sends no Authorization header when signed out', async () => {
    await service.initialize();

    http.get('/admin/settings').subscribe({ error: () => undefined });
    const req = backend.expectOne('/admin/settings');
    expect(req.request.headers.has('Authorization')).toBeFalse();
    req.flush({}, { status: 401, statusText: 'Unauthorized' });
  });

  it('marks the session expired when the agent answers 401', async () => {
    await signInWithLaunchCode();

    http.get('/admin/logs').subscribe({ error: () => undefined });
    backend.expectOne('/admin/logs').flush({}, { status: 401, statusText: 'Unauthorized' });

    expect(service.state()).toBe('expired');
    expect(service.getToken()).toBeNull();
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('signs out on the agent and clears the local session', async () => {
    await signInWithLaunchCode();

    const pending = service.signOut();
    const del = backend.expectOne('/local-auth/session');
    expect(del.request.method).toBe('DELETE');
    expect(del.request.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    del.flush({ success: true });
    await pending;

    expect(service.state()).toBe('missing');
    expect(service.getToken()).toBeNull();
  });
});
