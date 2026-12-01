# PaperGuard Performance & Gas Benchmarks

Generated from real measurements on local Node.js / PostgreSQL / Redis / Hardhat EVM.

## 1. Smart Contract Gas (`hardhat-gas-reporter`, `n=5`, `3` centres)

![Contract Gas Chart](./charts/gas-chart.png)

| Contract Method | Average Gas |
|---|---:|
| `registerCustodian` | 135,168 |
| `registerCentre` | 118,278 |
| `createExam` | 106,188 |
| `commitCodewordRoot` | 53,635 |
| `lockExam` | 61,278 |
| `openReleaseWindow` | 30,685 |
| `approveRelease` | 90,522 |
| `recordDelivery` | 92,896 |
| `slashNonDelivery` | 119,120 |
| `voteEmergencyAbort` | 91,992 |
| `anchorBatch` | 55,384 |

Raw reporter output saved at [`docs/gas-report.txt`](./gas-report.txt).

## 2. Cryptographic Operations on a 5.21 MB Exam Paper

![Crypto 5MB Timings Chart](./charts/crypto-5mb-chart.png)

| Operation | Iterations | Mean (ms) | p50 (ms) | p95 (ms) |
|---|---:|---:|---:|---:|
| `sha256_5mb` | 20 | 21.592 | 21.382 | 25.246 |
| `aes256GcmEncrypt_5mb` | 15 | 89.887 | 87.807 | 99.173 |
| `aes256GcmDecrypt_5mb` | 15 | 86.555 | 85.185 | 92.827 |
| `feldmanSplit_n5_t3` | 25 | 4.356 | 4.176 | 5.115 |
| `feldmanVerifyShare` | 25 | 29.676 | 29.569 | 31.233 |
| `feldmanCombine_t3` | 25 | 0.036 | 0.016 | 0.087 |
| `eciesEncrypt` | 50 | 3.261 | 3.217 | 3.784 |
| `eciesDecrypt` | 50 | 3.164 | 3.156 | 3.46 |
| `merkleTree36` | 40 | 0.347 | 0.311 | 0.543 |

## 3. Fastify + PostgreSQL + Redis API Latency

![API Latency Chart](./charts/api-latency-chart.png)

| Endpoint | Requests | Mean (ms) | p50 (ms) | p95 (ms) |
|---|---:|---:|---:|---:|
| `GET /health` | 50 | 1.748 | 1.504 | 3.072 |
| `GET /exams` | 50 | 1.246 | 1.208 | 1.562 |
| `GET /centres` | 50 | 1.226 | 1.072 | 1.536 |
| `GET /events` | 50 | 1.793 | 1.689 | 2.339 |
| `GET /public/status` | 50 | 1.129 | 1.087 | 1.525 |
| `POST /auth/siwe/nonce` | 50 | 1.209 | 1.135 | 1.859 |
