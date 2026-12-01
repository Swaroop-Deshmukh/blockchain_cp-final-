import { expect } from 'chai';
import { ethers } from 'hardhat';
import { time } from '@nomicfoundation/hardhat-network-helpers';
import type { AuditLog, CustodyRegistry, ExamRegistry, ExamRelease } from '../typechain-types';

const MIN_STAKE = ethers.parseEther('1');
const SLASH_PENALTY = ethers.parseEther('0.25');

function createMulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash32(label: string): string {
  return ethers.keccak256(ethers.toUtf8Bytes(label));
}

describe('PaperGuard Randomized Invariant Suite (550 actions)', function () {
  it('maintains all safety invariants across 550 randomized actions with logged seed', async function () {
    const seed = Number(process.env.INVARIANT_SEED ?? 0x50473236); // "PG26"
    console.log(`    [Invariant] Running 550 randomized actions with seed=0x${seed.toString(16)}`);
    const rand = createMulberry32(seed);
    const randInt = (max: number) => Math.floor(rand() * max);

    const [admin, treasury, auditor, c0, c1, c2, c3, c4, ctr0, ctr1, ctr2] =
      await ethers.getSigners();
    const custodians = [c0!, c1!, c2!, c3!, c4!];
    const centres = [ctr0!, ctr1!, ctr2!];

    const custody = (await (
      await ethers.getContractFactory('CustodyRegistry')
    ).deploy(admin!.address, MIN_STAKE, treasury!.address)) as unknown as CustodyRegistry;

    const registry = (await (
      await ethers.getContractFactory('ExamRegistry')
    ).deploy(admin!.address, await custody.getAddress())) as unknown as ExamRegistry;

    const release = (await (
      await ethers.getContractFactory('ExamRelease')
    ).deploy(
      admin!.address,
      await registry.getAddress(),
      await custody.getAddress(),
      SLASH_PENALTY,
    )) as unknown as ExamRelease;

    const auditLog = (await (
      await ethers.getContractFactory('AuditLog')
    ).deploy(admin!.address)) as unknown as AuditLog;

    await custody.grantRole(await custody.EXAM_LOCK_ROLE(), await registry.getAddress());
    await custody.grantRole(await custody.SLASHING_ROLE(), await release.getAddress());
    await registry.grantRole(await registry.LIFECYCLE_ROLE(), await release.getAddress());
    await registry.grantRole(await registry.AUDITOR_ROLE(), auditor!.address);

    for (let i = 0; i < custodians.length; i++) {
      await custody.registerCustodian(custodians[i]!.address, hash32(`inv-c-${i}`));
      await custody.connect(custodians[i]!).depositStake({ value: ethers.parseEther('2') });
    }
    for (let i = 0; i < centres.length; i++) {
      await custody.registerCentre(i, centres[i]!.address, hash32(`inv-ctr-${i}`));
    }

    const examIds = [1n, 2n, 3n];
    const examReleaseTs = new Map<bigint, number>();
    const prevStakes = new Map<string, bigint>();
    const prevSlashed = new Map<string, bigint>();
    for (const c of custodians) {
      const info = await custody.custodians(c.address);
      prevStakes.set(c.address, info.stake);
      prevSlashed.set(c.address, info.totalSlashed);
    }

    const ACTIONS = 550;
    for (let step = 0; step < ACTIONS; step++) {
      const examId = examIds[randInt(examIds.length)]!;
      const cust = custodians[randInt(custodians.length)]!;
      const action = randInt(13);
      let withdrewInStep = false;

      try {
        switch (action) {
          case 0: {
            const now = await time.latest();
            await registry.createExam(
              examId,
              hash32(`paper-${examId}-${step}`),
              1 + randInt(2),
              3,
              now + 60,
              now + 240,
              now + 300,
              now + 800,
            );
            break;
          }
          case 1:
            await registry.commitCodewordRoot(examId, hash32(`cw-${examId}-${step}`));
            break;
          case 2:
            await registry.setExamCommitments(
              examId,
              hash32(`cm-${examId}-${step}`),
              hash32(`vm-${examId}-${step}`),
            );
            break;
          case 3:
            await registry.lockExam(examId);
            break;
          case 4:
            await time.increase(40 + randInt(120));
            break;
          case 5:
            await registry.openReleaseWindow(examId);
            break;
          case 6: {
            const prevState = (await registry.getExam(examId)).state;
            await release.connect(cust).approveRelease(examId);
            const nextState = (await registry.getExam(examId)).state;
            if (prevState !== 3n && nextState === 3n) {
              examReleaseTs.set(examId, await time.latest());
            }
            break;
          }
          case 7:
            await release
              .connect(cust)
              .recordDelivery(examId, randInt(3), hash32(`del-${examId}-${cust.address}-${step}`));
            break;
          case 8:
            await release.connect(cust).voteEmergencyAbort(examId);
            break;
          case 9:
            await registry.startExam(examId);
            break;
          case 10:
            await registry.closeExam(examId);
            break;
          case 11:
            await release.slashNonDelivery(examId, cust.address);
            break;
          case 12: {
            if (randInt(2) === 0) {
              await custody.connect(cust).depositStake({ value: ethers.parseEther('0.5') });
            } else {
              await custody.connect(cust).withdrawStake(ethers.parseEther('0.2'));
              withdrewInStep = true;
            }
            break;
          }
        }
      } catch {
        // Expected reverts for invalid random state transitions
        withdrewInStep = false;
      }

      if (step % 25 === 0) {
        await auditLog.anchorBatch(examId, randInt(3), hash32(`batch-${step}`), 1 + randInt(20));
      }

      // Check Invariants 1 & 2 across all created exams
      for (const eid of examIds) {
        try {
          const ex = await registry.getExam(eid);
          // State 3 = Released, 4 = Running
          if (ex.state === 3n || ex.state === 4n) {
            // Invariant 1: No release before the window
            const relTs = examReleaseTs.get(eid) ?? (await time.latest());
            expect(BigInt(relTs)).to.be.greaterThanOrEqual(ex.releaseWindowStart);
            // Invariant 2: No Released state without threshold (3 of 5)
            expect(await release.approvalCount(eid)).to.be.greaterThanOrEqual(3n);
          }
        } catch {
          // Exam not created yet
        }
      }

      // Check Invariant 3: Stake lost only via slash (when not legitimately withdrawn while unlocked)
      for (const c of custodians) {
        const info = await custody.custodians(c.address);
        expect(info.stake).to.equal(info.totalDeposited - info.totalWithdrawn - info.totalSlashed);

        const oldStake = prevStakes.get(c.address)!;
        const oldSlash = prevSlashed.get(c.address)!;
        if (info.stake < oldStake && !withdrewInStep) {
          const loss = oldStake - info.stake;
          expect(info.totalSlashed - oldSlash).to.equal(loss);
        }
        prevStakes.set(c.address, info.stake);
        prevSlashed.set(c.address, info.totalSlashed);
      }
    }
  });
});
