import { hashPin, verifyPin } from './pin.util';

describe('pin.util', () => {
  it('hashes PINs with salted PBKDF2 (310,000 iterations) and verifies matches', async () => {
    const hash1 = await hashPin('123456');
    const hash2 = await hashPin('123456');

    expect(hash1.startsWith('pbkdf2$310000$')).toBeTrue();
    expect(hash1).not.toEqual(hash2);

    const ok = await verifyPin('123456', hash1);
    expect(ok).toEqual({ valid: true, needsRehash: false });

    const wrong = await verifyPin('654321', hash1);
    expect(wrong).toEqual({ valid: false, needsRehash: false });
  });

  it('verifies legacy unsalted SHA-256 hashes and flags needsRehash', async () => {
    // SHA-256("123456")
    const legacySha256 = '8d969eef6ecad3c29a3a629280e686cf0c3f5d5a86aff3ca12020c923adc6c92';

    const ok = await verifyPin('123456', legacySha256);
    expect(ok).toEqual({ valid: true, needsRehash: true });

    const wrong = await verifyPin('000000', legacySha256);
    expect(wrong).toEqual({ valid: false, needsRehash: true });
  });

  it('rejects corrupted, truncated, or low-iteration hashes safely', async () => {
    expect(await verifyPin('', 'pbkdf2$310000$abcd$abcd')).toEqual({ valid: false, needsRehash: false });
    expect(await verifyPin('123456', 'pbkdf2$invalid$abcd$abcd')).toEqual({ valid: false, needsRehash: false });
    expect(await verifyPin('123456', 'pbkdf2$100$abcd$abcd')).toEqual({ valid: false, needsRehash: false });
    expect(await verifyPin('123456', 'pbkdf2$310000$not-hex$abcd')).toEqual({ valid: false, needsRehash: false });
    expect(await verifyPin('123456', 'corrupted-value')).toEqual({ valid: false, needsRehash: false });
  });
});
