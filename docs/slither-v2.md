# Slither Report — v1 + v2 Contracts

Slither `0.11.6`, 76 detectors, run against a clean `hardhat compile` (Solidity 0.8.24, EVM `cancun`). OpenZeppelin is excluded via `--filter-paths node_modules`.

| Impact | Count | Status |
|---|---:|---|
| High | 1 | Reviewed: intentional (see below) |
| Medium | 0 | The 11 found on the first run (uninitialised locals, ignored return values) were fixed |
| Low | 20 | Reviewed: intentional (see below) |
| Informational | 8 | Assembly (BN254 precompiles), low-level `call{value}`, complexity |

## Reviewed findings

| Finding | Where | Why it is accepted |
|---|---|---|
| `arbitrary-send-eth` (High) | `LeakBounty._send` | The reward recipient is chosen by the reporter and authorised by their EIP-712 signature. That is the whole point of anonymous payout. A pull-payment design would make a fresh payout address pay gas it doesn't have. Every caller updates state first and is `nonReentrant`. The challenger and treasury recipients are fixed by contract state. |
| `timestamp` ×17 (Low) | v1 + v2 | Release windows, round times, challenge windows and the key-ceremony phases are time rules by design (as in v1). The time-lock itself does not trust `block.timestamp`; it trusts the beacon signature. |
| `calls-loop` ×2 (Low) | `CustodianDkg.finalize`, `DoubleLockRegistry.configureExam` | Bounded by 5 custodians and ≤ 255 centres. Calls go to the protocol's own `CustodyRegistry` / `LeakBounty`. |
| `reentrancy-events` (Low) | `CustodianDkg.finalize` | `DealerSlashed` reports the amount returned by the trusted `CustodyRegistry.slashCustodian` (`nonReentrant`), so it must follow the call. |
