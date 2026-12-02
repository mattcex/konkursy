// Niektóre strony (np. zgarniajto.pl) nie wysyłają certyfikatu pośredniego. Przeglądarki dociągają go same,
// Node.js – nie („unable to verify the first certificate”). Tu robot robi to samo co przeglądarka:
// z certyfikatu strony odczytuje adres wystawcy (AIA „CA Issuers”), pobiera certyfikat pośredni
// i łączy się z pełną weryfikacją – łańcuch musi prowadzić do zaufanego certyfikatu głównego.

import tls from 'node:tls';
import https from 'node:https';
import http from 'node:http';
import { X509Certificate } from 'node:crypto';

export const MISSING_ISSUER = new Set(['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY']);

const caByHost = new Map();

function download(url, { ca, headers = {}, redirects = 3, timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https:') ? https : http;
    const req = mod.get(url, { headers, ca, timeout }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        resolve(download(new URL(res.headers.location, url).href, { ca, headers, redirects: redirects - 1, timeout }));
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

/** Adres certyfikatu wystawcy z certyfikatu strony. Połączenie służy tylko do odczytu certyfikatu – nic nie jest wysyłane. */
function issuerUrl(host) {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ host, port: 443, servername: host, rejectUnauthorized: false }, () => {
      const cert = s.getPeerCertificate();
      s.destroy();
      const uris = (cert && cert.infoAccess && cert.infoAccess['CA Issuers - URI']) || [];
      if (uris[0]) resolve(uris[0]);
      else reject(new Error('certyfikat bez adresu wystawcy (AIA)'));
    });
    s.setTimeout(15000, () => s.destroy(new Error('timeout')));
    s.on('error', reject);
  });
}

async function caFor(host) {
  if (!caByHost.has(host)) {
    const url = await issuerUrl(host);
    const { status, body } = await download(url);
    if (status !== 200) throw new Error(`certyfikat wystawcy: HTTP ${status}`);
    const pem = new X509Certificate(body).toString(); // DER albo PEM → PEM
    caByHost.set(host, [...tls.rootCertificates, pem]);
  }
  return caByHost.get(host);
}

/** GET z dociągniętym certyfikatem pośrednim. Zwraca { status, text }. */
export async function getWithIssuer(url, headers = {}) {
  const ca = await caFor(new URL(url).hostname);
  const { status, body } = await download(url, { ca, headers });
  return { status, text: body.toString('utf8') };
}
