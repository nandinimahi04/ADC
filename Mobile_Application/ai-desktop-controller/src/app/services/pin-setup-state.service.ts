import { Injectable } from '@angular/core';

/**
 * Holds temporary PIN during setup only in memory (never persisted to localStorage).
 */
@Injectable({
  providedIn: 'root'
})
export class PinSetupStateService {
  private pendingPin: string | null = null;

  setPendingPin(pin: string): void {
    this.pendingPin = pin;
  }

  getPendingPin(): string | null {
    return this.pendingPin;
  }

  clearPendingPin(): void {
    this.pendingPin = null;
  }
}
