import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  IonContent,
  IonIcon
} from '@ionic/angular/standalone';
import { Router } from '@angular/router';
import { SQLiteService } from '../../services/sqlite.service';
import { hashPin, verifyPin } from '../../utils/pin.util';
import { PairedDevicesService } from '../../services/paired-devices.service';
import { SecureStorageService } from '../../services/secure-storage.service';

import { addIcons } from 'ionicons';
import {
  lockClosed,
  shieldCheckmark,
  wifi,
  fingerPrint,
  backspace,
  alertCircle
} from 'ionicons/icons';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [
    CommonModule,
    IonContent,
    IonIcon
  ],
  templateUrl: './login.page.html',
  styleUrls: ['./login.page.scss']
})
export class LoginPage {

  readonly MAX_PIN_LENGTH = 6;
  private readonly ATTEMPT_STATE_KEY = 'adc_pin_attempts';
  private readonly MAX_ATTEMPTS = 5;

  pin = '';
  errorMessage = '';
  shake = false;

  dots = Array(this.MAX_PIN_LENGTH);

  firstNine = [
    '1', '2', '3',
    '4', '5', '6',
    '7', '8', '9'
  ];

    constructor(
  private router: Router,
  private sqliteService: SQLiteService,
  private pairedDevices: PairedDevicesService,
  private secureStorage: SecureStorageService) {

    addIcons({
      lockClosed,
      shieldCheckmark,
      wifi,
      fingerPrint,
      backspace,
      alertCircle
    });

  }

  pressNumber(number: string): void {

    this.errorMessage = '';

    if (this.pin.length >= this.MAX_PIN_LENGTH) {
      return;
    }

    this.pin += number;

    if (this.pin.length === this.MAX_PIN_LENGTH) {
      this.authenticate();
    }

  }

  deleteDigit(): void {

    this.errorMessage = '';

    if (this.pin.length === 0) {
      return;
    }

    this.pin = this.pin.slice(0, -1);

  }

  fingerprintLogin(): void {

    alert('Biometric authentication will be added in Phase 2');

  }

  async authenticate(): Promise<void> {

  try {

    const lockRemainingSec = this.getLockRemainingSeconds();
    if (lockRemainingSec > 0) {
      this.errorMessage = `Too many wrong attempts. Try again in ${lockRemainingSec}s.`;
      this.pin = '';
      return;
    }

    // Get the hashed PIN stored in SQLite
    const savedPinHash =
      await this.sqliteService.getPinHash();

    if (!savedPinHash) {

      this.errorMessage =
        'No PIN found. Please create a PIN first.';

      this.pin = '';

      return;
    }

    // Verify PIN using PBKDF2 (or upgrade legacy SHA-256 hash automatically)
    const verification = await verifyPin(this.pin, savedPinHash);

    if (!verification.valid) {
      const lockSec = this.recordFailedAttempt();
      this.errorMessage = lockSec > 0
        ? `Too many wrong attempts. Locked for ${lockSec}s.`
        : 'Incorrect PIN. Try again.';

      this.shake = true;

      setTimeout(() => {
        this.shake = false;
      }, 450);

      setTimeout(() => {
        this.pin = '';
      }, 200);

      return;
    }

    this.clearFailedAttempts();

    if (verification.needsRehash) {
      const upgradedHash = await hashPin(this.pin);
      await this.sqliteService.savePin(upgradedHash);
    }

    await this.secureStorage.migrateLegacyLocalStorageTokens();

    // PIN is correct
    // Reconnect to a still-paired desktop if none is active.
    this.pairedDevices.ensureActive();

    const pairedDevice =
      localStorage.getItem('paired_device');

    if (pairedDevice) {

      this.router.navigate(['/dashboard']);

    } else {

      this.router.navigate(['/pair-device']);

    }

  } catch (error) {

    console.error(
      'PIN authentication failed:',
      error
    );

    this.errorMessage =
      'Unable to verify PIN. Please try again.';

    this.pin = '';
  }
}

  private getLockRemainingSeconds(): number {
    try {
      const raw = localStorage.getItem(this.ATTEMPT_STATE_KEY);
      if (!raw) return 0;
      const parsed = JSON.parse(raw) as { count?: number; lockedUntil?: number };
      if (parsed.lockedUntil && parsed.lockedUntil > Date.now()) {
        return Math.ceil((parsed.lockedUntil - Date.now()) / 1000);
      }
      return 0;
    } catch {
      return 0;
    }
  }

  private recordFailedAttempt(): number {
    let count = 0;
    try {
      const raw = localStorage.getItem(this.ATTEMPT_STATE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { count?: number };
        count = Number(parsed.count || 0);
      }
    } catch {
      count = 0;
    }
    count++;

    let lockMs = 0;
    if (count >= this.MAX_ATTEMPTS) {
      const over = count - this.MAX_ATTEMPTS;
      lockMs = Math.min(30000 * Math.pow(2, over), 15 * 60 * 1000);
    }

    localStorage.setItem(this.ATTEMPT_STATE_KEY, JSON.stringify({
      count,
      lockedUntil: lockMs > 0 ? Date.now() + lockMs : 0
    }));

    return lockMs > 0 ? Math.ceil(lockMs / 1000) : 0;
  }

  private clearFailedAttempts(): void {
    localStorage.removeItem(this.ATTEMPT_STATE_KEY);
  }

}