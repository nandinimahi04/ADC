import { PairingService } from '../services/pairing.service';
import { PairedDevicesService } from '../services/paired-devices.service';
import { SecureStorageService } from '../services/secure-storage.service';
import { environment } from '../../environments/environment';
import { Component } from '@angular/core';
import { Router } from '@angular/router';


import {
  IonContent,
  IonButton,
  IonIcon,
  AlertController
} from '@ionic/angular/standalone';

import { addIcons } from 'ionicons';

import {
  arrowBackOutline,
  qrCodeOutline,
  cameraOutline,
  informationCircleOutline,
  scanOutline,
  shieldCheckmarkOutline
} from 'ionicons/icons';

import {
  CapacitorBarcodeScanner,
  CapacitorBarcodeScannerTypeHint,
  CapacitorBarcodeScannerCameraDirection,
  CapacitorBarcodeScannerScanOrientation,
  CapacitorBarcodeScannerAndroidScanningLibrary
} from '@capacitor/barcode-scanner';

@Component({
  selector: 'app-pair-device',
  standalone: true,
  templateUrl: './pair-device.page.html',
  styleUrls: ['./pair-device.page.scss'],
  imports: [
    IonContent,
    IonButton,
    IonIcon
  ]
})
export class PairDevicePage {

    constructor(
  private router: Router,
  private pairingService: PairingService,
  private pairedDevices: PairedDevicesService,
  private secureStorage: SecureStorageService,
  private alertController: AlertController)  {

    addIcons({
      arrowBackOutline,
      qrCodeOutline,
      cameraOutline,
      informationCircleOutline,
      scanOutline,
      shieldCheckmarkOutline
    });

  }

  goBack(): void {

    this.router.navigate(['/login']);

  }

  async startScanner(): Promise<void> {

  try {

    console.log('Starting QR scanner...');

    const result =
      await CapacitorBarcodeScanner.scanBarcode({

        hint:
          CapacitorBarcodeScannerTypeHint.QR_CODE,

        cameraDirection:
          CapacitorBarcodeScannerCameraDirection.BACK,

        scanOrientation:
          CapacitorBarcodeScannerScanOrientation.PORTRAIT,

        scanInstructions:
          'Point your camera at the QR code displayed on your desktop.',

        scanButton:
          true,

        scanText:
          'Scan QR Code',

        android: {
          scanningLibrary:
            CapacitorBarcodeScannerAndroidScanningLibrary.MLKIT
        }

      });


    console.log(
      'QR scan result:',
      result
    );


    const scannedData =
      result.ScanResult;


    if (!scannedData) {

      console.log(
        'No QR code detected.'
      );

      return;

    }


    console.log(
      'Raw QR data:',
      scannedData
    );


    // ==========================================
    // PARSE QR DATA
    // ==========================================

    let pairingData: any;

    try {

      pairingData =
        JSON.parse(scannedData);

    } catch (error) {

      console.error(
        'Invalid QR code format:',
        error
      );

      alert(
        'This is not a valid AI Desktop Controller QR code.'
      );

      return;

    }


    // ==========================================
    // VALIDATE QR TYPE
    // ==========================================

    if (
      pairingData.type !==
      'AI_DESKTOP_CONTROLLER'
    ) {

      alert(
        'Invalid Desktop Controller QR code.'
      );

      return;

    }


    // ==========================================
    // VALIDATE REQUIRED DATA
    // ==========================================

    if (
      !pairingData.deviceId ||
      !pairingData.ipAddress ||
      !pairingData.port ||
      !pairingData.pairingToken
    ) {

      alert(
        'QR code is missing required pairing information.'
      );

      return;

    }


    console.log(
      'Desktop device:',
      pairingData.deviceName
    );

    console.log(
      'Desktop device ID:',
      pairingData.deviceId
    );

    console.log(
      'Desktop IP:',
      pairingData.ipAddress
    );

    console.log(
      'Desktop port:',
      pairingData.port
    );


    // ==========================================
    // CHECK EXPIRATION
    // ==========================================

    if (pairingData.expiresAt) {

      const expiresAt =
        new Date(
          pairingData.expiresAt
        ).getTime();

      if (
        Date.now() > expiresAt
      ) {

        alert(
          'This QR code has expired. Please generate a new QR code on the desktop.'
        );

        return;

      }

    }


    const protocol = pairingData.protocol === 'https' ? 'https' : 'http';
    if (environment.production && protocol !== 'https') {
      alert('Production builds require an HTTPS QR code with certificate pinning.');
      return;
    }
    if (protocol === 'https' && !pairingData.certFingerprint) {
      alert('QR code is missing the required HTTPS certificate fingerprint.');
      return;
    }

    // ==========================================
    // PAIRING PIN: only if the desktop asks for it
    // (ADC_PAIRING_REQUIRE_PIN=true). By default scanning
    // the QR code is enough.
    // ==========================================

    let pairingPin: string | undefined;
    if (pairingData.pinRequired === true) {
      const pin = await this.promptForPairingPin(
        pairingData.deviceName || 'Desktop'
      );
      if (!pin) {
        return;
      }
      pairingPin = pin;
    }

    // ==========================================
    // VERIFY WITH DESKTOP AGENT
    // ==========================================

    console.log(
      'Sending pairing request to Desktop Agent...'
    );


    const response =
      await this.pairingService.verifyPairing(
        pairingData,
        pairingPin
      );


    // ==========================================
    // SUCCESS
    // ==========================================

    if (
      response.success
    ) {

      console.log(
        'Desktop Agent pairing successful.'
      );


      // Store non-secret pairing metadata locally; keep token in Android Keystore.
      localStorage.setItem(
        'paired_device',
        JSON.stringify({
          deviceId:
            pairingData.deviceId,

          deviceName:
            response.data?.device?.deviceName || 'Android Device',

          ipAddress:
            pairingData.ipAddress,

          port:
            pairingData.port,

          protocol:
            pairingData.protocol === 'https' ? 'https' : 'http',

          certFingerprint:
            pairingData.certFingerprint ?? null
        })
      );

      localStorage.removeItem('desktop_authentication');

      if (
        response.data?.authentication
      ) {
        await this.secureStorage.setDeviceAuth(
          pairingData.deviceId,
          response.data.authentication
        );
      }

      // Add this desktop to the paired-devices list
      // (shown in Settings > Paired Devices).
      this.pairedDevices.upsert({
        deviceId:
          pairingData.deviceId,

        deviceName:
          pairingData.deviceName ||
          response.data?.device?.deviceName ||
          'Desktop',

        ipAddress:
          pairingData.ipAddress,

        port:
          pairingData.port,

        protocol:
          pairingData.protocol === 'https' ? 'https' : 'http',

        certFingerprint:
          pairingData.certFingerprint ?? null,

        pairedAt:
          response.data?.device?.pairedAt ||
          new Date().toISOString(),

        authentication:
          response.data?.authentication
      });


      console.log(
        'Device paired successfully.'
      );


      this.router.navigate(
        ['/dashboard']
      );

    }

  } catch (error) {

    console.error(
      'Pairing failed:',
      error
    );


    alert(
      error instanceof Error
        ? error.message
        : 'Failed to connect to Desktop Agent.'
    );

  }

}

  private async promptForPairingPin(desktopName: string): Promise<string | null> {
    return new Promise<string | null>(async (resolve) => {
      const alert = await this.alertController.create({
        header: 'Verify Pairing PIN',
        message: `Enter the 6-digit Pairing PIN displayed on ${desktopName}.`,
        backdropDismiss: false,
        inputs: [
          {
            name: 'pin',
            type: 'tel',
            placeholder: '6-digit PIN',
            attributes: {
              maxlength: 6,
              inputmode: 'numeric'
            }
          }
        ],
        buttons: [
          {
            text: 'Cancel',
            role: 'cancel',
            handler: () => resolve(null)
          },
          {
            text: 'Pair',
            handler: (data: { pin?: string }) => {
              const pin = (data?.pin || '').trim();
              if (!/^\d{6}$/.test(pin)) {
                return false;
              }
              resolve(pin);
              return true;
            }
          }
        ]
      });

      await alert.present();
    });
  }

}