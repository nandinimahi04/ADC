import { TestBed } from '@angular/core/testing';
import { PairedDevicesService } from './paired-devices.service';
import { PinnedTransportService, CertificateVerificationError } from './pinned-transport.service';
import { SecureStorageService } from './secure-storage.service';

describe('PinnedTransportService & Multi-Laptop Credential Isolation', () => {
  let transport: PinnedTransportService;
  let pairedDevices: PairedDevicesService;
  let secureStorage: SecureStorageService;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({});
    transport = TestBed.inject(PinnedTransportService);
    pairedDevices = TestBed.inject(PairedDevicesService);
    secureStorage = TestBed.inject(SecureStorageService);
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('rejects unpinned HTTPS connections before sending tokens', async () => {
    await expectAsync(
      transport.request({
        url: 'https://192.168.1.25:5000/system/info',
        method: 'GET',
        headers: { Authorization: 'Bearer secret' },
        certFingerprint: ''
      })
    ).toBeRejectedWithError(CertificateVerificationError);
  });

  it('isolates tokens and certificate fingerprints independently per laptop', async () => {
    pairedDevices.upsert({
      deviceId: 'laptop-a',
      deviceName: 'Work Laptop',
      ipAddress: '192.168.1.10',
      port: 5000,
      protocol: 'https',
      certFingerprint: 'AA:BB:CC:DD',
      pairedAt: '2026-12-03T00:00:00.000Z',
      authentication: {
        accessToken: 'token-laptop-a',
        tokenType: 'Bearer',
        expiresAt: '2099-01-01T00:00:00.000Z'
      }
    });

    pairedDevices.upsert({
      deviceId: 'laptop-b',
      deviceName: 'Home Laptop',
      ipAddress: '192.168.1.20',
      port: 5000,
      protocol: 'https',
      certFingerprint: '11:22:33:44',
      pairedAt: '2026-12-03T00:01:00.000Z',
      authentication: {
        accessToken: 'token-laptop-b',
        tokenType: 'Bearer',
        expiresAt: '2099-01-01T00:00:00.000Z'
      }
    });

    // Tokens must NEVER appear in localStorage
    const registryRaw = localStorage.getItem('paired_devices') || '';
    expect(registryRaw.includes('token-laptop-a')).toBeFalse();
    expect(registryRaw.includes('token-laptop-b')).toBeFalse();

    const authA = await secureStorage.getDeviceAuth('laptop-a');
    const authB = await secureStorage.getDeviceAuth('laptop-b');
    expect(authA?.accessToken).toBe('token-laptop-a');
    expect(authB?.accessToken).toBe('token-laptop-b');

    // Forgetting laptop-a must NOT touch laptop-b's credentials or fingerprint
    pairedDevices.forget('laptop-a');
    expect(await secureStorage.getDeviceAuth('laptop-a')).toBeNull();
    expect((await secureStorage.getDeviceAuth('laptop-b'))?.accessToken).toBe('token-laptop-b');
    expect(pairedDevices.get('laptop-b')?.certFingerprint).toBe('11:22:33:44');
  });
});
