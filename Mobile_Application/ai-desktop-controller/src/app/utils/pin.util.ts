const PBKDF2_ITERATIONS = 310000;
const SALT_BYTES = 16;
const DERIVED_BITS = 256;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function legacySha256(pin: string): Promise<string> {
  const data = new TextEncoder().encode(pin);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(hashBuffer));
}

async function derivePbkdf2(pin: string, salt: Uint8Array, iterations: number): Promise<string> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pin),
    'PBKDF2',
    false,
    ['deriveBits']
  );

  const saltCopy = new Uint8Array(salt);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltCopy,
      iterations,
      hash: 'SHA-256'
    },
    keyMaterial,
    DERIVED_BITS
  );

  return bytesToHex(new Uint8Array(bits));
}

export async function hashPin(pin: string): Promise<string> {
  const salt = new Uint8Array(SALT_BYTES);
  crypto.getRandomValues(salt);
  const derivedHex = await derivePbkdf2(pin, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${derivedHex}`;
}

export async function verifyPin(
  pin: string,
  storedHash: string
): Promise<{ valid: boolean; needsRehash: boolean }> {
  if (!pin || !storedHash) {
    return { valid: false, needsRehash: false };
  }

  if (storedHash.startsWith('pbkdf2$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 4) {
      return { valid: false, needsRehash: false };
    }
    const iterations = Number(parts[1]);
    const saltHex = parts[2];
    const expectedHex = parts[3];
    if (!Number.isInteger(iterations) || iterations < 10000 || !/^[0-9a-f]+$/i.test(saltHex)) {
      return { valid: false, needsRehash: false };
    }
    const actualHex = await derivePbkdf2(pin, hexToBytes(saltHex), iterations);
    return {
      valid: constantTimeEqual(actualHex, expectedHex),
      needsRehash: iterations < PBKDF2_ITERATIONS
    };
  }

  // Legacy unsalted SHA-256 fallback (verify once and trigger upgrade to PBKDF2)
  if (/^[0-9a-f]{64}$/i.test(storedHash)) {
    const legacyHash = await legacySha256(pin);
    return {
      valid: constantTimeEqual(legacyHash, storedHash.toLowerCase()),
      needsRehash: true
    };
  }

  return { valid: false, needsRehash: false };
}