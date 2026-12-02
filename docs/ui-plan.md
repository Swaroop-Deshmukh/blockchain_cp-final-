# PaperGuard UI Plan — "Exam Integrity Network"

PaperGuard is used by different people, in different places, under different pressures. The UI is therefore split into **five workspaces**, one per real-world actor. Each workspace has a look that fits where and how it is used.

## 1. Visual language (from the two references)

| Skin | Reference | Used by | Why |
|---|---|---|---|
| **Holographic HQ** (light) | `admin.mp4`: clean light SaaS board, rounded cards, pill tags, one iridescent card | Exam Board HQ, Public portal | Daylight office work: planning, scheduling, oversight. The **iridescent hologram** is the same security hologram printed on real mark sheets and certificates, so it stands for "verified, cannot be forged". |
| **Control Room** (dark) | `centre.mp4`: dark sci-fi HUD, thin cyan lines, rotating 3D centrepiece, telemetry columns | Examination Centre, Custodian Vaults, Integrity Office | High-security operations at a fixed moment (09:00 opening, leak response). Dark, focused, every number live. The 3D centrepiece is the **sealed exam paper inside its three locks**. |

Each workspace opens in its own skin automatically. The theme toggle is still available as a manual override.

**Shared motifs**
- **Blockchain:** block-height ticker, hash chips, chain-link connectors between pipeline stages, an on-chain verified ✓ on every anchored fact.
- **Education:** exam papers and seals, seat grids, a mortarboard-shield logo, mark-sheet hologram.
- **Language:** plain role words such as "Board Observer", "time key" and "unlock pieces", never crypto jargon on the main surfaces.

## 2. Workspaces, screens and features

| Workspace | Who | Screens (route) | Key features |
|---|---|---|---|
| **Exam Board HQ** (light) | Board admins | **HQ Dashboard** `/` · Exam Wizard `/exams/setup` · Candidates & Centres `/admin` · Key Ceremony `/v2/ceremony` · System `/system` | Exam **pipeline board** (Draft → Sealed → Release window → Released → Running → Closed → Audited) with a card per exam, quorum progress and custodian avatars. Holographic **Integrity Shield** card (alerts, bounty pool, deposits). Live chain feed. "Next step" guide. |
| **Custodian Vault** (dark) | 5 independent officials | Custodian Console `/custody/approvals` · Key Ceremony `/v2/ceremony` | Personal key-holder console: unlock, approve and send unlock pieces, stake, abort vote, ceremony steps. |
| **Examination Centre** (dark) | Superintendent, Board Observer, invigilators, print operator | **Centre Command** `/centre/opening` · Legacy vault `/centre/vault` · CBT / Print launchers | **3D sealed-paper vault** with three lock rings (Board release · Time key · Committee) that turn green and open live. Seat-hall map, beacon countdown, committee key-file slots, opening record. |
| **Integrity Office** (dark) | 3 auditors, Grievance Committee | Forensics Lab `/audit/forensics` · Leak Bounty Board `/leaks/board` · Chain Explorer `/explorer` | Leak alerts, trace heatmaps, in-browser signing with personal key files, report lifecycle. |
| **Public** (light) | Students, parents, anyone | Public Verification `/public/status` · Report a Leak `/leaks/report` | Plain-language integrity status per exam, anonymous leak reporting with a receipt. |

Candidate CBT (`apps/exam-client`) and Print Station (`apps/print-station`) stay calm, distraction-free and accessible: they are exam rooms, not dashboards.

## 3. Build order

1. **Design system + shell:** both skins as tokens; workspace-grouped navigation; logo; holographic and HUD primitives. Every existing page inherits the new look.
2. **Flagship screens:** HQ Dashboard (pipeline board + holographic card) and Centre Command (3D vault HUD).
3. **Remaining screens** polished per workspace: Custodian Vault, Integrity Office, Public portal.
4. **Verification:** screenshots of every screen at 1440 px and 390 px, the WCAG AA audit in both skins, and the full Playwright suite.

## 4. Rules that must not break

- All `data-testid`s, element ids, routes and button names used by the Playwright specs are kept.
- WCAG AA contrast in both skins (checked with axe in CI); no horizontal overflow at 390 px.
- No hardcoded hashes or fake data: every number shown comes from the chain or a service.
- 3D runs only where WebGL exists and is lazy-loaded; a static fallback is shown otherwise.
