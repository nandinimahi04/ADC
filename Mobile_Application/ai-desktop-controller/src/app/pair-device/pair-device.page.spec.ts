import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AlertController } from '@ionic/angular/standalone';
import { CapacitorBarcodeScanner } from '@capacitor/barcode-scanner';

import { PairDevicePage } from './pair-device.page';
import { PairingService } from '../services/pairing.service';
import { PairedDevicesService } from '../services/paired-devices.service';
import { SecureStorageService } from '../services/secure-storage.service';

describe('PairDevicePage', () => {
  let component: PairDevicePage;
  let fixture: ComponentFixture<PairDevicePage>;
  let pairing: jasmine.SpyObj<PairingService>;
  let alerts: jasmine.SpyObj<AlertController>;

  const qr = (extra: Record<string, unknown> = {}) => JSON.stringify({
    type: 'AI_DESKTOP_CONTROLLER',
    deviceName: 'Laptop',
    deviceId: 'desk-1',
    ipAddress: '192.168.1.20',
    port: 5000,
    protocol: 'https',
    certFingerprint: 'AA:BB',
    pairingToken: 'token',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    ...extra
  });

  beforeEach(() => {
    localStorage.removeItem('paired_device');
    pairing = jasmine.createSpyObj<PairingService>('PairingService', ['verifyPairing']);
    pairing.verifyPairing.and.resolveTo({ success: true, message: 'ok', data: undefined });
    alerts = jasmine.createSpyObj<AlertController>('AlertController', ['create']);

    TestBed.configureTestingModule({
      imports: [PairDevicePage],
      providers: [
        { provide: PairingService, useValue: pairing },
        { provide: AlertController, useValue: alerts },
        { provide: PairedDevicesService, useValue: jasmine.createSpyObj('PairedDevicesService', ['upsert']) },
        { provide: SecureStorageService, useValue: jasmine.createSpyObj('SecureStorageService', ['setDeviceAuth']) },
        { provide: Router, useValue: jasmine.createSpyObj<Router>('Router', ['navigate']) }
      ]
    });
    fixture = TestBed.createComponent(PairDevicePage);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => localStorage.removeItem('paired_device'));

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('pairs straight after scanning the QR code, without asking for a PIN', async () => {
    spyOn(CapacitorBarcodeScanner, 'scanBarcode').and.resolveTo({ ScanResult: qr(), format: 0 } as never);

    await component.startScanner();

    expect(alerts.create).not.toHaveBeenCalled();
    expect(pairing.verifyPairing).toHaveBeenCalledOnceWith(jasmine.objectContaining({ deviceId: 'desk-1' }), undefined);
    expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(['/dashboard']);
  });

  it('still asks for the PIN when the desktop requires it (pinRequired in the QR code)', async () => {
    spyOn(CapacitorBarcodeScanner, 'scanBarcode').and.resolveTo({ ScanResult: qr({ pinRequired: true }), format: 0 } as never);
    alerts.create.and.callFake(async (opts) => {
      const pair = (opts?.buttons as { text: string; handler: (d: unknown) => unknown }[]).find(b => b.text === 'Pair')!;
      return { present: async () => { pair.handler({ pin: '123456' }); } } as never;
    });

    await component.startScanner();

    expect(alerts.create).toHaveBeenCalledTimes(1);
    expect(pairing.verifyPairing).toHaveBeenCalledOnceWith(jasmine.objectContaining({ deviceId: 'desk-1' }), '123456');
  });
});
