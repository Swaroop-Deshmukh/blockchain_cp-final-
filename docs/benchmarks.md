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
| `sha256_5mb` | 20 | 21.926 | 22.078 | 24.816 |
| `aes256GcmEncrypt_5mb` | 15 | 83.504 | 81.861 | 96.173 |
| `aes256GcmDecrypt_5mb` | 15 | 85.093 | 84.338 | 94.454 |
| `feldmanSplit_n5_t3` | 25 | 4.647 | 4.567 | 5.498 |
| `feldmanVerifyShare` | 25 | 29.997 | 29.652 | 32.559 |
| `feldmanCombine_t3` | 25 | 0.036 | 0.016 | 0.093 |
| `eciesEncrypt` | 50 | 3.26 | 3.1 | 4.479 |
| `eciesDecrypt` | 50 | 3.128 | 3.049 | 3.606 |
| `merkleTree36` | 40 | 0.325 | 0.304 | 0.385 |

## 3. Fastify + PostgreSQL + Redis API Latency

![API Latency Chart](./charts/api-latency-chart.png)

| Endpoint | Requests | Mean (ms) | p50 (ms) | p95 (ms) |
|---|---:|---:|---:|---:|
| `GET /health` | 50 | 2.189 | 1.87 | 3.897 |
| `GET /exams` | 50 | 1.607 | 1.532 | 2.142 |
| `GET /centres` | 50 | 1.651 | 1.62 | 2.082 |
| `GET /events` | 50 | 2.569 | 2.411 | 3.939 |
| `GET /public/status` | 50 | 1.543 | 1.428 | 2.197 |
| `POST /auth/siwe/nonce` | 50 | 1.314 | 1.251 | 1.654 |
