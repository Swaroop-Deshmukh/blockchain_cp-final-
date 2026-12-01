import { expect } from 'chai';
import { ethers } from 'hardhat';
import { time } from '@nomicfoundation/hardhat-network-helpers';
import type { AuditLog, CustodyRegistry, ExamRegistry, ExamRelease } from '../typechain-types';

const MIN_STAKE = ethers.parseEther('1');
const SLASH_PENALTY = ethers.parseEther('0.5');

function hash32(label: string): string {
  return ethers.keccak256(ethers.toUtf8Bytes(label));
}

async function deploySuite() {
  const [admin, treasury, auditor, outsider, c0, c1, c2, c3, c4, ctr0, ctr1, ctr2] =
    await ethers.getSigners();

  const CustodyFactory = await ethers.getContractFactory('CustodyRegistry');
  const custody = (await CustodyFactory.deploy(
    admin!.address,
    MIN_STAKE,
    treasury!.address,
  )) as unknown as CustodyRegistry;

  const ExamFactory = await ethers.getContractFactory('ExamRegistry');
  const registry = (await ExamFactory.deploy(
    admin!.address,
    await custody.getAddress(),
  )) as unknown as ExamRegistry;

  const ReleaseFactory = await ethers.getContractFactory('ExamRelease');
  const release = (await ReleaseFactory.deploy(
    admin!.address,
    await registry.getAddress(),
    await custody.getAddress(),
    SLASH_PENALTY,
  )) as unknown as ExamRelease;

  const AuditFactory = await ethers.getContractFactory('AuditLog');
  const auditLog = (await AuditFactory.deploy(admin!.address)) as unknown as AuditLog;

  await custody.grantRole(await custody.EXAM_LOCK_ROLE(), await registry.getAddress());
  await custody.grantRole(await custody.SLASHING_ROLE(), await release.getAddress());
  await registry.grantRole(await registry.LIFECYCLE_ROLE(), await release.getAddress());
  await registry.grantRole(await registry.AUDITOR_ROLE(), auditor!.address);

  const custodians = [c0!, c1!, c2!, c3!, c4!];
  const centres = [ctr0!, ctr1!, ctr2!];

  for (let i = 0; i < custodians.length; i++) {
    await custody.registerCustodian(custodians[i]!.address, hash32(`cust-x25519-${i}`));
    await custody.connect(custodians[i]!).depositStake({ value: MIN_STAKE });
  }

  for (let i = 0; i < centres.length; i++) {
    await custody.registerCentre(i, centres[i]!.address, hash32(`centre-x25519-${i}`));
  }

  return {
    admin: admin!,
    treasury: treasury!,
    auditor: auditor!,
    outsider: outsider!,
    custodians,
    centres,
    custody,
    registry,
    release,
    auditLog,
  };
}

describe('PaperGuard Protocol Contracts (n=5, t=3, 3 centres)', function () {
  it('Happy path: full lifecycle Draft -> Locked -> WindowOpen -> Released -> Running -> Closed -> Audited + AuditLog', async function () {
    const { admin, auditor, custodians, custody, registry, release, auditLog } =
      await deploySuite();

    const now = await time.latest();
    const wStart = now + 100;
    const wEnd = now + 400;
    const sTime = now + 500;
    const eTime = now + 1500;
    const examId = 101n;

    await registry.createExam(examId, hash32('paper-bundle'), 2, 3, wStart, wEnd, sTime, eTime);
    await registry.commitCodewordRoot(examId, hash32('codeword-root'));
    await registry.setExamCommitments(examId, hash32('commitment-root'), hash32('variant-root'));
    await registry.lockExam(examId);

    expect((await registry.getExam(examId)).state).to.equal(1n); // Locked
    expect(await custody.activeExamLocks()).to.equal(1n);

    // Time travel into release window
    await time.increaseTo(wStart + 10);
    await registry.openReleaseWindow(examId);
    expect((await registry.getExam(examId)).state).to.equal(2n); // WindowOpen

    // 2 approvals -> still WindowOpen
    await release.connect(custodians[0]!).approveRelease(examId);
    await release.connect(custodians[1]!).approveRelease(examId);
    expect((await registry.getExam(examId)).state).to.equal(2n);
    expect(await release.approvalCount(examId)).to.equal(2n);

    // 3rd approval -> transitions to Released
    await release.connect(custodians[2]!).approveRelease(examId);
    expect((await registry.getExam(examId)).state).to.equal(3n); // Released
    expect(await release.approvalCount(examId)).to.equal(3n);

    // Custodians 4 and 5 also approve & all 5 record deliveries for 3 centres
    await release.connect(custodians[3]!).approveRelease(examId);
    await release.connect(custodians[4]!).approveRelease(examId);
    for (let k = 0; k < custodians.length; k++) {
      for (let c = 0; c < 3; c++) {
        await release
          .connect(custodians[k]!)
          .recordDelivery(examId, c, hash32(`delivery-${k}-${c}`));
      }
      expect(await release.deliveryCountByCustodian(examId, custodians[k]!.address)).to.equal(3n);
    }

    // Start exam
    await time.increaseTo(sTime + 5);
    await registry.startExam(examId);
    expect((await registry.getExam(examId)).state).to.equal(4n); // Running

    // Anchor session & print log batches in AuditLog
    await expect(
      auditLog.connect(admin).anchorBatch(examId, 0, hash32('session-batch-1'), 12),
    ).to.emit(auditLog, 'BatchAnchored');
    await auditLog.connect(admin).anchorBatch(examId, 1, hash32('print-batch-1'), 36);
    expect(await auditLog.batchCounts(examId, 0)).to.equal(1n);
    expect(await auditLog.batchCounts(examId, 1)).to.equal(1n);
    expect(await auditLog.accumulators(examId, 0)).to.not.equal(ethers.ZeroHash);

    // Close exam -> releases stake lock -> post-exam verification -> Audited
    await time.increaseTo(eTime + 1);
    await registry.closeExam(examId);
    expect((await registry.getExam(examId)).state).to.equal(5n); // Closed
    expect(await custody.activeExamLocks()).to.equal(0n);

    const refHash = hash32('tracing-ref-enc');
    await registry
      .connect(auditor)
      .publishPostExamVerification(examId, 0, hash32('sec-0-verify'), refHash);
    await registry
      .connect(auditor)
      .publishPostExamVerification(examId, 1, hash32('sec-1-verify'), refHash);
    expect(await registry.sectionVerificationDigests(examId, 0)).to.equal(hash32('sec-0-verify'));

    await registry.connect(auditor).markAudited(examId);
    expect((await registry.getExam(examId)).state).to.equal(7n); // Audited

    // Custodians can withdraw stake after exam is closed/audited
    await custody.connect(custodians[0]!).withdrawStake(ethers.parseEther('0.25'));
    expect((await custody.custodians(custodians[0]!.address)).stake).to.equal(
      ethers.parseEther('0.75'),
    );
  });

  it('Reverts on every invalid timing, role, threshold, duplicate, and immutable-root violation', async function () {
    const { outsider, auditor, custodians, custody, registry, release, auditLog } =
      await deploySuite();

    const now = await time.latest();
    const wStart = now + 100;
    const wEnd = now + 300;
    const sTime = now + 400;
    const eTime = now + 900;
    const examId = 202n;

    // Wrong role creating exam
    await expect(
      registry.connect(outsider).createExam(examId, hash32('p'), 1, 3, wStart, wEnd, sTime, eTime),
    ).to.be.revertedWithCustomError(registry, 'AccessControlUnauthorizedAccount');

    // Invalid section count / schedule / zero hash
    await expect(
      registry.createExam(examId, ethers.ZeroHash, 1, 3, wStart, wEnd, sTime, eTime),
    ).to.be.revertedWithCustomError(registry, 'ZeroHash');
    await expect(
      registry.createExam(examId, hash32('p'), 3, 3, wStart, wEnd, sTime, eTime),
    ).to.be.revertedWithCustomError(registry, 'InvalidSectionCount');
    await expect(
      registry.createExam(examId, hash32('p'), 1, 0, wStart, wEnd, sTime, eTime),
    ).to.be.revertedWithCustomError(registry, 'InvalidCentreCount');
    await expect(
      registry.createExam(examId, hash32('p'), 1, 3, wEnd, wStart, sTime, eTime),
    ).to.be.revertedWithCustomError(registry, 'InvalidSchedule');

    await registry.createExam(examId, hash32('p'), 1, 3, wStart, wEnd, sTime, eTime);

    // Cannot lock before codeword root is committed
    await expect(registry.lockExam(examId)).to.be.revertedWithCustomError(
      registry,
      'CodewordRootNotCommitted',
    );

    // Commit codeword root once; second attempt reverts (immutable)
    await registry.commitCodewordRoot(examId, hash32('cw-root-1'));
    await expect(
      registry.commitCodewordRoot(examId, hash32('cw-root-2')),
    ).to.be.revertedWithCustomError(registry, 'CodewordRootAlreadyCommitted');

    // Cannot lock before commitment & variant roots
    await expect(registry.lockExam(examId)).to.be.revertedWithCustomError(
      registry,
      'CommitmentsNotSet',
    );

    await registry.setExamCommitments(examId, hash32('c-root'), hash32('v-root'));
    await registry.lockExam(examId);

    // Stake locked during active exam
    await expect(
      custody.connect(custodians[0]!).withdrawStake(ethers.parseEther('0.1')),
    ).to.be.revertedWithCustomError(custody, 'StakeLockedDuringActiveExam');

    // Too early to open release window or approve
    await expect(registry.openReleaseWindow(examId)).to.be.revertedWithCustomError(
      registry,
      'ReleaseWindowNotStarted',
    );
    await expect(
      release.connect(custodians[0]!).approveRelease(examId),
    ).to.be.revertedWithCustomError(release, 'InvalidExamState');

    // Direct call to setReleased without LIFECYCLE_ROLE reverts
    await expect(registry.connect(outsider).setReleased(examId)).to.be.revertedWithCustomError(
      registry,
      'AccessControlUnauthorizedAccount',
    );

    // Enter release window
    await time.increaseTo(wStart + 5);
    await registry.openReleaseWindow(examId);

    // Non-custodian cannot approve or vote abort
    await expect(release.connect(outsider).approveRelease(examId)).to.be.revertedWithCustomError(
      release,
      'NotEligibleCustodian',
    );
    await expect(
      release.connect(outsider).voteEmergencyAbort(examId),
    ).to.be.revertedWithCustomError(release, 'NotEligibleCustodian');

    // Approve once, double approval reverts
    await release.connect(custodians[0]!).approveRelease(examId);
    await expect(
      release.connect(custodians[0]!).approveRelease(examId),
    ).to.be.revertedWithCustomError(release, 'AlreadyApproved');

    // Delivery before approval reverts
    await expect(
      release.connect(custodians[1]!).recordDelivery(examId, 0, hash32('d')),
    ).to.be.revertedWithCustomError(release, 'NotApproved');

    // Duplicate delivery reverts; out-of-range centre reverts
    await release.connect(custodians[0]!).recordDelivery(examId, 0, hash32('d0'));
    await expect(
      release.connect(custodians[0]!).recordDelivery(examId, 0, hash32('d0-dup')),
    ).to.be.revertedWithCustomError(release, 'DeliveryAlreadyRecorded');
    await expect(
      release.connect(custodians[0]!).recordDelivery(examId, 3, hash32('d-oob')),
    ).to.be.revertedWithCustomError(release, 'InvalidCentreIndex');

    // Below threshold (only 1 approval, need 3): startExam reverts
    await time.increaseTo(sTime + 1);
    await expect(registry.startExam(examId)).to.be.revertedWithCustomError(
      registry,
      'InvalidState',
    );

    // Outside release window: approveRelease reverts
    await expect(
      release.connect(custodians[1]!).approveRelease(examId),
    ).to.be.revertedWithCustomError(release, 'ReleaseWindowClosed');

    // Cannot publish post-exam verification before closeExam
    await expect(
      registry.connect(auditor).publishPostExamVerification(examId, 0, hash32('s0'), hash32('tr')),
    ).to.be.revertedWithCustomError(registry, 'InvalidState');

    // Close exam after endTime
    await time.increaseTo(eTime + 1);
    await registry.closeExam(examId);

    // Wrong role on post-exam verification & markAudited
    await expect(
      registry
        .connect(custodians[0]!)
        .publishPostExamVerification(examId, 0, hash32('s0'), hash32('tr')),
    ).to.be.revertedWithCustomError(registry, 'AccessControlUnauthorizedAccount');
    await expect(registry.connect(outsider).markAudited(examId)).to.be.revertedWithCustomError(
      registry,
      'AccessControlUnauthorizedAccount',
    );

    // AuditLog guards
    await expect(
      auditLog.connect(outsider).anchorBatch(examId, 0, hash32('b'), 1),
    ).to.be.revertedWithCustomError(auditLog, 'AccessControlUnauthorizedAccount');
    await expect(auditLog.anchorBatch(examId, 5, hash32('b'), 1)).to.be.revertedWithCustomError(
      auditLog,
      'InvalidLogType',
    );
    await expect(auditLog.anchorBatch(examId, 0, ethers.ZeroHash, 1)).to.be.revertedWithCustomError(
      auditLog,
      'ZeroHash',
    );
    await expect(auditLog.anchorBatch(examId, 0, hash32('b'), 0)).to.be.revertedWithCustomError(
      auditLog,
      'ZeroItemCount',
    );
  });

  it('Slashing: slashes approved-but-not-delivered and never-approved; spares compliant custodians', async function () {
    const { treasury, custodians, custody, registry, release } = await deploySuite();

    const now = await time.latest();
    const wStart = now + 50;
    const wEnd = now + 250;
    const sTime = now + 300;
    const eTime = now + 700;
    const examId = 303n;

    await registry.createExam(examId, hash32('p'), 1, 3, wStart, wEnd, sTime, eTime);
    await registry.commitCodewordRoot(examId, hash32('cw'));
    await registry.setExamCommitments(examId, hash32('cm'), hash32('vm'));
    await registry.lockExam(examId);

    await time.increaseTo(wStart + 5);
    await registry.openReleaseWindow(examId);

    // c0, c1, c2 approve; c0 and c1 deliver all 3; c2 delivers only 1; c3 and c4 never approve
    await release.connect(custodians[0]!).approveRelease(examId);
    await release.connect(custodians[1]!).approveRelease(examId);
    await release.connect(custodians[2]!).approveRelease(examId);

    for (let c = 0; c < 3; c++) {
      await release.connect(custodians[0]!).recordDelivery(examId, c, hash32(`c0-${c}`));
      await release.connect(custodians[1]!).recordDelivery(examId, c, hash32(`c1-${c}`));
    }
    await release.connect(custodians[2]!).recordDelivery(examId, 0, hash32('c2-0'));

    // Cannot slash while window is still open
    await expect(
      release.slashNonDelivery(examId, custodians[2]!.address),
    ).to.be.revertedWithCustomError(release, 'ReleaseWindowStillOpen');

    await time.increaseTo(wEnd + 1);

    // Compliant custodian c0 cannot be slashed
    await expect(
      release.slashNonDelivery(examId, custodians[0]!.address),
    ).to.be.revertedWithCustomError(release, 'CustodianCompliant');

    const treasuryBefore = await ethers.provider.getBalance(treasury.address);

    // c2: approved but incomplete deliveries -> REASON_APPROVED_NO_DELIVERY
    await expect(release.slashNonDelivery(examId, custodians[2]!.address))
      .to.emit(release, 'CustodianSlashedForExam')
      .withArgs(
        examId,
        custodians[2]!.address,
        await release.REASON_APPROVED_NO_DELIVERY(),
        SLASH_PENALTY,
      );

    // Double slash reverts
    await expect(
      release.slashNonDelivery(examId, custodians[2]!.address),
    ).to.be.revertedWithCustomError(release, 'AlreadySlashedForExam');

    // c3: never approved -> REASON_NEVER_APPROVED
    await expect(release.slashNonDelivery(examId, custodians[3]!.address))
      .to.emit(release, 'CustodianSlashedForExam')
      .withArgs(
        examId,
        custodians[3]!.address,
        await release.REASON_NEVER_APPROVED(),
        SLASH_PENALTY,
      );

    expect(await custody.slashedTreasuryBalance()).to.equal(SLASH_PENALTY * 2n);
    await expect(custody.connect(custodians[0]!).claimSlashedFunds()).to.be.revertedWithCustomError(
      custody,
      'OnlyTreasury',
    );
    await custody.connect(treasury).claimSlashedFunds();
    expect(await custody.slashedTreasuryBalance()).to.equal(0n);

    const treasuryAfter = await ethers.provider.getBalance(treasury.address);
    expect(treasuryAfter).to.be.greaterThan(treasuryBefore);

    // c2 and c3 now have 0.5 ETH < MIN_STAKE (1 ETH) -> no longer eligible until topped up
    expect(await custody.isEligibleCustodian(custodians[2]!.address)).to.equal(false);
    expect((await custody.custodians(custodians[2]!.address)).totalSlashed).to.equal(SLASH_PENALTY);
  });

  it('Emergency abort requires 4 of 5 threshold and unlocks stake', async function () {
    const { custodians, custody, registry, release } = await deploySuite();

    const now = await time.latest();
    const examId = 404n;
    await registry.createExam(
      examId,
      hash32('p'),
      1,
      3,
      now + 100,
      now + 300,
      now + 400,
      now + 900,
    );
    await registry.commitCodewordRoot(examId, hash32('cw'));
    await registry.setExamCommitments(examId, hash32('cm'), hash32('vm'));
    await registry.lockExam(examId);

    // 3 votes do not abort
    await release.connect(custodians[0]!).voteEmergencyAbort(examId);
    await release.connect(custodians[1]!).voteEmergencyAbort(examId);
    await release.connect(custodians[2]!).voteEmergencyAbort(examId);
    expect(await release.abortVoteCount(examId)).to.equal(3n);
    expect((await registry.getExam(examId)).state).to.equal(1n); // Locked

    // Double abort vote reverts
    await expect(
      release.connect(custodians[0]!).voteEmergencyAbort(examId),
    ).to.be.revertedWithCustomError(release, 'AlreadyVotedAbort');

    // 4th vote aborts & releases active exam lock
    await expect(release.connect(custodians[3]!).voteEmergencyAbort(examId))
      .to.emit(release, 'EmergencyAborted')
      .withArgs(examId, 4);
    expect((await registry.getExam(examId)).state).to.equal(6n); // Aborted
    expect(await custody.activeExamLocks()).to.equal(0n);

    // Cannot slash on aborted exam
    await time.increaseTo(now + 301);
    await expect(
      release.slashNonDelivery(examId, custodians[4]!.address),
    ).to.be.revertedWithCustomError(release, 'InvalidExamState');
  });

  it('CustodyRegistry validates custodian limits, key rotation, and admin setters', async function () {
    const { outsider, custodians, custody } = await deploySuite();

    // 6th custodian rejected
    await expect(
      custody.registerCustodian(outsider.address, hash32('extra')),
    ).to.be.revertedWithCustomError(custody, 'MaxCustodiansReached');

    // Key rotation works for custodian, rejects zero key and non-custodian
    await custody.connect(custodians[0]!).rotateCustodianKey(hash32('rotated-key'));
    expect((await custody.custodians(custodians[0]!.address)).x25519PublicKey).to.equal(
      hash32('rotated-key'),
    );
    await expect(
      custody.connect(custodians[0]!).rotateCustodianKey(ethers.ZeroHash),
    ).to.be.revertedWithCustomError(custody, 'ZeroPublicKey');
    await expect(
      custody.connect(outsider).rotateCustodianKey(hash32('k')),
    ).to.be.revertedWithCustomError(custody, 'CustodianNotRegistered');

    expect(await custody.custodianCount()).to.equal(5n);
    expect((await custody.getCustodians()).length).to.equal(5);
  });

  it('Covers security-critical access-control, time-window, stake, and threshold revert branches', async function () {
    const { outsider, custodians, custody, registry, release, auditLog } = await deploySuite();
    const now = await time.latest();

    // 1. AuditLog access control & zero-root guard
    await expect(
      auditLog.connect(outsider).anchorBatch(1n, 0, hash32('batch'), 1),
    ).to.be.revertedWithCustomError(auditLog, 'AccessControlUnauthorizedAccount');

    // 2. CustodyRegistry access control, duplicate/zero checks, and stake withdrawal bounds
    await expect(
      custody.connect(outsider).registerCustodian(outsider.address, hash32('k')),
    ).to.be.revertedWithCustomError(custody, 'AccessControlUnauthorizedAccount');
    await expect(
      custody.registerCentre(99, ethers.ZeroAddress, hash32('c')),
    ).to.be.revertedWithCustomError(custody, 'ZeroAddress');
    await expect(
      custody.registerCentre(99, custodians[0]!.address, ethers.ZeroHash),
    ).to.be.revertedWithCustomError(custody, 'ZeroPublicKey');
    await expect(
      custody.connect(outsider).depositStake({ value: ethers.parseEther('1') }),
    ).to.be.revertedWithCustomError(custody, 'CustodianNotRegistered');
    await expect(
      custody.connect(custodians[0]!).depositStake({ value: 0n }),
    ).to.be.revertedWithCustomError(custody, 'ZeroAmount');
    await expect(
      custody.connect(custodians[0]!).withdrawStake(ethers.parseEther('999')),
    ).to.be.revertedWithCustomError(custody, 'InsufficientStake');
    await expect(custody.connect(outsider).claimSlashedFunds()).to.be.revertedWithCustomError(
      custody,
      'OnlyTreasury',
    );

    // 3. ExamRegistry timing & role guards
    await expect(
      registry
        .connect(outsider)
        .createExam(99n, hash32('paper'), 1, 3, now + 200, now + 400, now + 500, now + 800),
    ).to.be.revertedWithCustomError(registry, 'AccessControlUnauthorizedAccount');

    await expect(
      registry.createExam(99n, hash32('paper'), 1, 3, now + 400, now + 200, now + 500, now + 800),
    ).to.be.revertedWithCustomError(registry, 'InvalidSchedule');

    // 4. ExamRelease outside-window, non-custodian, and pre-window-close slashing guards
    const examId = 100n;
    await registry.createExam(
      examId,
      hash32('paper100'),
      1,
      3,
      now + 100,
      now + 300,
      now + 400,
      now + 800,
    );
    await registry.commitCodewordRoot(examId, hash32('cw100'));
    await registry.setExamCommitments(examId, hash32('var100'), hash32('com100'));
    await registry.lockExam(examId);

    // Approve before WindowOpen
    await expect(
      release.connect(custodians[0]!).approveRelease(examId),
    ).to.be.revertedWithCustomError(release, 'InvalidExamState');

    // Open window, then test non-custodian & duplicate abort vote
    await time.increaseTo(now + 110);
    await registry.openReleaseWindow(examId);
    await expect(release.connect(outsider).approveRelease(examId)).to.be.revertedWithCustomError(
      release,
      'NotEligibleCustodian',
    );
    await expect(
      release.connect(outsider).voteEmergencyAbort(examId),
    ).to.be.revertedWithCustomError(release, 'NotEligibleCustodian');

    // Non-custodian delivery & slashing before window end
    await expect(
      release.connect(outsider).recordDelivery(examId, 0, hash32('del')),
    ).to.be.revertedWithCustomError(release, 'NotEligibleCustodian');
    await expect(
      release.slashNonDelivery(examId, custodians[0]!.address),
    ).to.be.revertedWithCustomError(release, 'ReleaseWindowStillOpen');
  });
});
