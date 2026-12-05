import { Injectable } from '@angular/core';
import { DeviceNameService } from './device-name.service';
import { PinnedTransportService } from './pinned-transport.service';
import { environment } from '../../environments/environment';

export interface DesktopPairingData {
  type: string;
  deviceName: string;
  deviceId: string;
  ipAddress: string;
  port: number;
  protocol?: 'http' | 'https';
  certFingerprint?: string | null;
  pinRequired?: boolean;
  pairingToken: string;
  timestamp: string;
  expiresAt: string;
}

export interface PairingResponse {
  success: boolean;
  message: string;
  data?: {
    status: string;
    device: {
      deviceId: string;
      deviceName: string;
      pairedAt: string;
    };
    authentication?: any;
  };
}

@Injectable({
  providedIn: 'root'
})
export class PairingService {


  constructor(
    private deviceNameService: DeviceNameService,
    private transport: PinnedTransportService
  ) {}

  /**
   * Verify the Android device with
   * the Desktop Agent.
   */
  async verifyPairing(
    pairingData: DesktopPairingData,
    pairingPin?: string
  ): Promise<PairingResponse> {

    const protocol = pairingData.protocol === 'https' ? 'https' : 'http';
    if (environment.production && protocol !== 'https') {
      throw new Error('Production mobile builds require HTTPS pairing.');
    }
    if (protocol === 'https' && !pairingData.certFingerprint) {
      throw new Error('QR code is missing the HTTPS certificate fingerprint.');
    }

    const url =
      `${protocol}://${pairingData.ipAddress}:${pairingData.port}/pair/verify`;

    console.log(
      'Connecting to Desktop Agent:',
      url
    );

    // Get the actual custom Android device name // before creating the request body. 
    const androidDeviceName =
     (await this.deviceNameService.getName()).trim() || 'Android Device';
    console.log( 'Android device name:', androidDeviceName );


    const response =
      await this.transport.request({
        url,
        method: 'POST',
        certFingerprint: pairingData.certFingerprint ?? null,
        protocol,
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({

          // Desktop device identity
          deviceId:
            pairingData.deviceId,

          // One-time QR token
          pairingToken:
            pairingData.pairingToken,

          // 6-digit pairing PIN displayed on desktop screen
          ...(pairingPin ? { pairingPin: pairingPin.trim() } : {}),

          // Android device name
          deviceName:
           androidDeviceName

        })
      });

    const result =
      await response.json<PairingResponse>();

    console.log(
      'Pairing response:',
      result
    );

    if (!response.ok) {

      throw new Error(
        result?.message ||
        'Desktop Agent pairing failed'
      );

    }

    return result;
  }
}