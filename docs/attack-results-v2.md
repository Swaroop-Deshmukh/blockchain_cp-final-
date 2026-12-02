# PaperGuard v2 Attack Simulations (#16–#27)

Executed by [`tests/src/v2-doublelock-e2e.test.ts`](../tests/src/v2-doublelock-e2e.test.ts) against a live local Hardhat chain (`chainId 31337`). The stack runs as real services: relay, board-node, 5 custodian nodes, 3 centre nodes, the time beacon, forensics and the public leak relay. Raw output: `test-output/v2-e2e-results.json` (written by each test run). Contract-level coverage of the same rules is in [`contracts/test/PaperGuardV2.test.ts`](../contracts/test/PaperGuardV2.test.ts).

**Result: 10 / 10 integration steps pass, covering all 12 v2 attacks.**

| # | Attack | Defence | Observed result | Verdict |
|---|---|---|---|---|
| 16 | 3 custodians collude before release time | Double lock: the officials' secret alone does not give the paper key | Before release time, the full committee plus 3 custodian pieces still could not open the paper ("Time lock closed") | **PASS** |
| 17 | Forged time key, or a valid key for the wrong round | BLS verification against the beacon key registered on-chain | Beacon refused the future round (HTTP 425); forged and wrong-round keys rejected | **PASS** |
| 18 | A custodian signs a false unlock piece | DLEQ proof check at the centre + on-chain fraud proof (`UnlockDisputes`) | Piece rejected at opening; custodian 5 slashed on-chain | **PASS** |
| 19 | Disputes abused to publish 3 pieces | 2-disclosure cap per (exam, centre, section) | Third dispute reverts `DisclosureLimitReached` (contract test) | **PASS** |
| 20 | A custodian cheats in the key ceremony | Complaint → must answer on-chain with a valid share, or is disqualified and slashed | Disqualified dealer slashed; group key built from qualified dealers only (contract test) | **PASS** |
| 21 | Someone copies another person's leak report | Commitment binds the reporter's key | Copied reveal reverted `CommitmentMismatch` | **PASS** |
| 22 | Auditors frame a seat that was never committed | Seat leaf must be in the codeword root committed before distribution | Reverted `SeatNotInCommittedRoot`; fake report rejected 2 of 3 | **PASS** |
| 23 | One rogue auditor attests alone | 2-of-3 EIP-712 quorum | Duplicated single signature reverted `QuorumNotMet` | **PASS** |
| 24 | Leak **before** release time (3 custodians + beacon key colluding) | On-chain report timestamp decides responsibility | Traced to Centre 3's copy; `BreachAlert`; centre deposit untouched (5 ETH); reporter paid 1.5 ETH from the pool | **PASS** |
| 25 | All 4 centre staff try to open without the Board Observer | Observer secret is a mandatory part of the centre key | Refused: "Board Observer must be present" | **PASS** |
| 26 | Thief takes the centre PC / disk | Centre key exists only when the committee meets; disk holds ciphertext only | Disk scan of board, relay, beacon, forensics, 3 centres and 5 custodians: zero plaintext | **PASS** |
| 27 | Wrong PIN, or a key file from another centre | scrypt key file + committee membership check | Both refused | **PASS** |

**End-to-end bounty case (realistic leak):** at 09:20 a seat at Centre 2 leaked the paper. A reporter with no wallet reported it anonymously. Forensics traced it **to the exact seat** (S-02) using the surviving invisible seat mark. 2 of 3 auditors attested, and the chain emitted `AbortRecommended`. The centre challenged, and the Grievance Committee upheld the accusation 2 of 3. The centre's 5 ETH deposit was slashed, and 1.5 ETH went to an address the reporter chose.

**Honest limits** (unchanged from v1 unless noted):
- Opening early still needs collusion of **≥ 3 custodians AND the beacon operators**. Test #24 shows what happens then: the leak is detected and attributed, but it is not prevented.
- Tracing still needs text or a text PDF (no OCR).
- Once 3 custodians have delivered, an emergency abort is procedural, not cryptographic.
