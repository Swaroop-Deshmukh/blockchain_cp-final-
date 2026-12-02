import fs from 'node:fs';
import path from 'node:path';

/**
 * Local v2 setup, run by `pnpm start` once every service is healthy. It performs the same steps the
 * real officials would perform from their own consoles, through the nodes' own HTTP APIs:
 *
 *  1. Custodian key ceremony: board opens it; each custodian node deals, verifies and seals its share.
 *  2. Each centre forms its 5-member Opening Committee; key files go to data/committee-keyfiles/
 *     (one PIN-sealed file per official — in a real deployment each official takes theirs on a USB stick).
 *  3. The board approves each committee on-chain (the board appoints the Observer).
 */

export const DEV_COMMITTEE = (centre) => [
  {
    role: 'centre_superintendent',
    name: `Centre ${centre + 1} Superintendent`,
    pin: `sup${centre}-2026`,
  },
  { role: 'deputy_superintendent', name: `Centre ${centre + 1} Deputy`, pin: `dep${centre}-2026` },
  {
    role: 'board_observer',
    name: `Board Observer (Centre ${centre + 1})`,
    pin: `obs${centre}-2026`,
  },
  {
    role: 'senior_invigilator',
    name: `Centre ${centre + 1} Invigilator A`,
    pin: `inva${centre}-2026`,
  },
  {
    role: 'senior_invigilator',
    name: `Centre ${centre + 1} Invigilator B`,
    pin: `invb${centre}-2026`,
  },
];

async function call(url, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new Error(`${method} ${url} → ${res.status}: ${json.error ?? JSON.stringify(json)}`);
  return json;
}

export async function runV2Setup({
  dataRoot,
  custodianPassphrases,
  centreConsoleTokens,
  log = () => {},
}) {
  const board = 'http://127.0.0.1:4002';
  const custodians = custodianPassphrases.map((_, i) => `http://127.0.0.1:${4011 + i}`);
  const centres = centreConsoleTokens.map((_, i) => `http://127.0.0.1:${4021 + i}`);

  // 1. key ceremony
  const { epoch } = await call(`${board}/v2/dkg/open`, {
    method: 'POST',
    body: { dealingPeriod: 3600, complaintPeriod: 3600, answerPeriod: 3600 },
  });
  const tokens = [];
  for (let i = 0; i < custodians.length; i++) {
    const { token } = await call(`${custodians[i]}/console/unlock`, {
      method: 'POST',
      body: { passphrase: custodianPassphrases[i] },
    });
    tokens.push(token);
  }
  for (let i = 0; i < custodians.length; i++)
    await call(`${custodians[i]}/v2/dkg/${epoch}/deal`, {
      method: 'POST',
      body: {},
      token: tokens[i],
    });
  for (let i = 0; i < custodians.length; i++)
    await call(`${custodians[i]}/v2/dkg/${epoch}/verify`, {
      method: 'POST',
      body: {},
      token: tokens[i],
    });
  const fin = await call(`${board}/v2/dkg/${epoch}/finalize`, { method: 'POST', body: {} });
  for (let i = 0; i < custodians.length; i++)
    await call(`${custodians[i]}/v2/dkg/${epoch}/complete`, {
      method: 'POST',
      body: {},
      token: tokens[i],
    });
  log(
    `[v2-setup] Custodian key ceremony #${epoch} complete; group key ${String(fin.groupPublicKey).slice(0, 20)}…`,
  );

  // 2–3. opening committees
  const keyfileRoot = path.join(dataRoot, 'committee-keyfiles');
  for (let c = 0; c < centres.length; c++) {
    const members = DEV_COMMITTEE(c);
    const formed = await call(`${centres[c]}/v2/committee/form`, {
      method: 'POST',
      body: { members },
      token: centreConsoleTokens[c],
    });
    const dir = path.join(keyfileRoot, `centre-${c}`);
    fs.mkdirSync(dir, { recursive: true });
    formed.keyFiles.forEach((kf, k) => {
      fs.writeFileSync(
        path.join(dir, `member-${k + 1}-${members[k].role}.json`),
        JSON.stringify(kf, null, 2),
      );
    });
    await call(`${board}/v2/committees/${c}/approve`, { method: 'POST', body: {} });
    log(`[v2-setup] Centre ${c + 1} Opening Committee formed and approved`);
  }
  return { epoch, keyfileRoot };
}
