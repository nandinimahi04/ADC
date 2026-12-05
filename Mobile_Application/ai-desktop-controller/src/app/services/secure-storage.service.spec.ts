import { TestBed } from '@angular/core/testing';
import { SecureStorageService } from './secure-storage.service';

describe('SecureStorageService', () => {
  let service: SecureStorageService;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({});
    service = TestBed.inject(SecureStorageService);
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('stores and removes device auth without writing tokens to localStorage', async () => {
    await service.setDeviceAuth('laptop-1', {
      accessToken: 'secret-token-1',
      tokenType: 'Bearer',
      expiresAt: '2099-01-01T00:00:00.000Z'
    });

    expect(localStorage.getItem('desktop_authentication')).toBeNull();
    const loaded = await service.getDeviceAuth('laptop-1');
    expect(loaded?.accessToken).toBe('secret-token-1');

    await service.removeDeviceAuth('laptop-1');
    expect(await service.getDeviceAuth('laptop-1')).toBeNull();
  });

  it('migrates and scrubs legacy plaintext localStorage tokens', async () => {
    localStorage.setItem('paired_device', JSON.stringify({ deviceId: 'laptop-legacy' }));
    localStorage.setItem('desktop_authentication', JSON.stringify({
      accessToken: 'legacy-plaintext-token',
      tokenType: 'Bearer',
      expiresAt: '2099-01-01T00:00:00.000Z'
    }));

    const loaded = await service.getDeviceAuth('laptop-legacy');
    expect(loaded?.accessToken).toBe('legacy-plaintext-token');
    expect(localStorage.getItem('desktop_authentication')).toBeNull();
  });
});
