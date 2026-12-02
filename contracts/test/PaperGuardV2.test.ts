import { expect } from 'chai';
import { ethers } from 'hardhat';
import { time } from '@nomicfoundation/hardhat-network-helpers';
import type { HardhatEthersSigner } from '@nomicfoundation/hardhat-ethers/signers';
import type {
  CentreOpening,
  CustodianDkg,
  CustodyRegistry,
  DoubleLockRegistry,
  ExamRegistry,
  ExamRelease,
  LeakBounty,
  UnlockDisputes,
} from '../typechain-types';
import {
  StandardMerkleTree,
  beaconGenerateKeypair,
  createOpeningCommittee,
  dkgCombineSecretShare,
  dkgCreateDealing,
  dkgGroupPublicKey,
  dkgVerificationKey,
  partialDecrypt,
  thresholdEncrypt,
  utf8ToBytes,
  type CommitteeCredential,
  type DkgDealing,
} from '@paperguard/crypto';

const MIN_STAKE = ethers.parseEther('1');
const SLASH = ethers.parseEther('0.5');
const ETH = (v: string) => ethers.parseEther(v);
const PARAMS = {
  centreBond: ETH('5'),
  slashDuringExam: ETH('1.5'),
  rewardPreRelease: ETH('1.5'),
  rewardPreStart: ETH('1.5'),
  rewardDuringExam: ETH('0.5'),
  challengeBond: ETH('0.5'),
  challengeWindow: 72 * 3600,
  poolShareBps: 2000,
};
const coder = ethers.AbiCoder.defaultAbiCoder();

function pointToPair(hex: string): [bigint, bigint] {
  const b = hex.startsWith('0x') ? hex.slice(2) : hex;
  return [BigInt(`0x${b.slice(0, 64)}`), BigInt(`0x${b.slice(64, 128)}`)];
}
function pairToHex(p: readonly [bigint, bigint] | readonly bigint[]): string {
  return `0x${p[0]!.toString(16).padStart(64, '0')}${p[1]!.toString(16).padStart(64, '0')}`;
}
const label = (s: string) => ethers.keccak256(ethers.toUtf8Bytes(s));

async function deployAll() {
  const signers = await ethers.getSigners();
  const [admin, treasury, auditorRole, outsider] = signers as HardhatEthersSigner[];
  const custodians = signers.slice(4, 9) as HardhatEthersSigner[];
  const centres = signers.slice(9, 12) as HardhatEthersSigner[];
  const auditors = signers.slice(12, 15) as HardhatEthersSigner[];
  const grievance = signers.slice(15, 18) as HardhatEthersSigner[];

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
    SLASH,
  )) as unknown as ExamRelease;
  const dkg = (await (
    await ethers.getContractFactory('CustodianDkg')
  ).deploy(admin!.address, await custody.getAddress(), SLASH)) as unknown as CustodianDkg;
  const doubleLock = (await (
    await ethers.getContractFactory('DoubleLockRegistry')
  ).deploy(
    admin!.address,
    await registry.getAddress(),
    await dkg.getAddress(),
  )) as unknown as DoubleLockRegistry;
  const disputes = (await (
    await ethers.getContractFactory('UnlockDisputes')
  ).deploy(
    await custody.getAddress(),
    await dkg.getAddress(),
    await doubleLock.getAddress(),
    SLASH,
  )) as unknown as UnlockDisputes;
  const opening = (await (
    await ethers.getContractFactory('CentreOpening')
  ).deploy(
    admin!.address,
    await custody.getAddress(),
    await registry.getAddress(),
    await doubleLock.getAddress(),
  )) as unknown as CentreOpening;
  const bounty = (await (
    await ethers.getContractFactory('LeakBounty')
  ).deploy(
    admin!.address,
    await registry.getAddress(),
    await custody.getAddress(),
    await doubleLock.getAddress(),
    treasury!.address,
    auditors.map((a) => a.address) as [string, string, string],
    grievance.map((a) => a.address) as [string, string, string],
    PARAMS,
  )) as unknown as LeakBounty;

  await custody.grantRole(await custody.EXAM_LOCK_ROLE(), await registry.getAddress());
  await custody.grantRole(await custody.SLASHING_ROLE(), await release.getAddress());
  await custody.grantRole(await custody.SLASHING_ROLE(), await dkg.getAddress());
  await custody.grantRole(await custody.SLASHING_ROLE(), await disputes.getAddress());
  await registry.grantRole(await registry.LIFECYCLE_ROLE(), await release.getAddress());
  await registry.grantRole(await registry.AUDITOR_ROLE(), auditorRole!.address);
  await doubleLock.setCentreBonds(await bounty.getAddress());

  for (let i = 0; i < 5; i++) {
    await custody.registerCustodian(custodians[i]!.address, label(`cust-${i}`));
    await custody.connect(custodians[i]!).depositStake({ value: ETH('2') });
  }
  for (let i = 0; i < 3; i++) {
    await custody.registerCentre(i, centres[i]!.address, label(`centre-${i}`));
  }
  return {
    admin: admin!,
    treasury: treasury!,
    outsider: outsider!,
    custodians,
    centres,
    auditors,
    grievance,
    custody,
    registry,
    release,
    dkg,
    doubleLock,
    disputes,
    opening,
    bounty,
  };
}

type Suite = Awaited<ReturnType<typeof deployAll>>;

/** Honest 5-custodian ceremony run end to end on-chain. */
async function runCeremony(s: Suite) {
  await s.dkg.openEpoch(100, 100, 100);
  const epoch = await s.dkg.currentEpoch();
  const dealings: DkgDealing[] = [];
  for (let i = 0; i < 5; i++) {
    const d = dkgCreateDealing(i + 1, 5, 3);
    dealings.push(d);
    await s.dkg
      .connect(s.custodians[i]!)
      .postCommitments(epoch, d.commitments.map(pointToPair) as never);
  }
  await time.increase(301);
  await s.dkg.finalize(epoch);
  const shares = new Map<number, bigint>();
  for (let j = 1; j <= 5; j++) {
    shares.set(
      j,
      dkgCombineSecretShare(
        dealings.map((d) => d.shares.find((x) => x.recipientIndex === j)!.value),
      ),
    );
  }
  return { epoch, dealings, shares };
}

/** Creates a v2 exam with seats committed in the v2 leaf format, configured for the double lock. */
async function createV2Exam(s: Suite, examId: bigint, epoch: bigint, beaconId: string) {
  const now = BigInt(await time.latest());
  const wStart = now + 1000n;
  const wEnd = now + 2000n;
  const releaseAt = now + 3000n;
  const start = now + 4000n;
  const end = now + 8000n;

  const seats: Array<{ centreIndex: number; seatHash: string; codewordDigest: string }> = [];
  for (let c = 0; c < 3; c++) {
    for (let k = 0; k < 4; k++) {
      seats.push({
        centreIndex: c,
        seatHash: label(`seat-${examId}-${c}-${k}`),
        codewordDigest: label(`cw-${c}-${k}`),
      });
    }
  }
  const tree = StandardMerkleTree.fromEncodedLeaves(
    seats.map((x) =>
      ethers.getBytes(
        coder.encode(
          ['uint256', 'uint16', 'bytes32', 'bytes32'],
          [examId, x.centreIndex, x.seatHash, x.codewordDigest],
        ),
      ),
    ),
  );

  await s.registry.createExam(examId, label(`paper-${examId}`), 1, 3, wStart, wEnd, start, end);
  await s.registry.commitCodewordRoot(examId, tree.root);
  await s.registry.setExamCommitments(examId, label('commitments'), label('variants'));
  const round = await s.doubleLock.roundAt(beaconId, releaseAt);
  await s.doubleLock.configureExam(examId, epoch, beaconId, round);
  await s.registry.lockExam(examId);
  const cfg = await s.doubleLock.getConfig(examId);
  return { wStart, wEnd, start, end, round, releaseTime: cfg.releaseTime, seats, tree };
}

async function bondAllCentres(s: Suite) {
  for (let c = 0; c < 3; c++) {
    await s.bounty.connect(s.centres[c]!).depositCentreBond(c, { value: PARAMS.centreBond });
  }
}

async function registerBeacon(s: Suite) {
  const beacon = beaconGenerateKeypair();
  const beaconId = label('local-quicknet');
  const genesis = (await time.latest()) - 10;
  await s.doubleLock.registerBeacon(beaconId, beacon.publicKey, genesis, 3);
  return { beaconId, beacon };
}

async function releaseExam(s: Suite, examId: bigint, wStart: bigint) {
  await time.increaseTo(wStart);
  await s.registry.openReleaseWindow(examId);
  for (let i = 0; i < 3; i++) await s.release.connect(s.custodians[i]!).approveRelease(examId);
}

describe('PaperGuard v2 — key ceremony (CustodianDkg)', function () {
  it('computes the same group key and verification keys on-chain as the off-chain ceremony', async function () {
    const s = await deployAll();
    const { epoch, dealings, shares } = await runCeremony(s);
    const qualified = dealings.map((d) => d.commitments);
    const onChainPk = await s.dkg.groupPublicKey(epoch);
    expect(pairToHex(onChainPk)).to.equal(dkgGroupPublicKey(qualified));
    for (let j = 1; j <= 5; j++) {
      expect(pairToHex(await s.dkg.verificationKey(epoch, j))).to.equal(
        dkgVerificationKey(qualified, j),
      );
    }
    expect(shares.size).to.equal(5);
    expect((await s.dkg.getEpoch(epoch)).qualifiedCount).to.equal(5);
  });

  it('complaints: answered complaint keeps the dealer, unanswered and silent dealers are disqualified and slashed', async function () {
    const s = await deployAll();
    await s.dkg.openEpoch(100, 100, 100);
    const epoch = await s.dkg.currentEpoch();
    const dealings = [1, 2, 3, 4].map((i) => dkgCreateDealing(i, 5, 3));
    for (let i = 0; i < 4; i++) {
      await s.dkg
        .connect(s.custodians[i]!)
        .postCommitments(epoch, dealings[i]!.commitments.map(pointToPair) as never);
    }
    await expect(
      s.dkg
        .connect(s.custodians[0]!)
        .postCommitments(epoch, dealings[0]!.commitments.map(pointToPair) as never),
    ).to.be.revertedWithCustomError(s.dkg, 'AlreadyPosted');
    await expect(
      s.dkg
        .connect(s.outsider)
        .postCommitments(epoch, dealings[0]!.commitments.map(pointToPair) as never),
    ).to.be.revertedWithCustomError(s.dkg, 'NotParticipant');
    await expect(
      s.dkg.connect(s.custodians[4]!).postCommitments(epoch, [
        [1n, 3n],
        [1n, 2n],
        [1n, 2n],
      ] as never),
    ).to.be.revertedWithCustomError(s.dkg, 'InvalidCommitment');
    // custodian 5 never posts
    await expect(s.dkg.connect(s.custodians[0]!).complain(epoch, 2)).to.be.revertedWithCustomError(
      s.dkg,
      'WrongPhase',
    );
    await time.increase(101);
    await s.dkg.connect(s.custodians[0]!).complain(epoch, 2); // against dealer 2
    await s.dkg.connect(s.custodians[1]!).complain(epoch, 3); // against dealer 3
    await expect(s.dkg.connect(s.custodians[0]!).complain(epoch, 5)).to.be.revertedWithCustomError(
      s.dkg,
      'DealerDidNotPost',
    );
    await time.increase(101);
    const owed = dealings[1]!.shares.find((x) => x.recipientIndex === 1)!.value;
    await expect(
      s.dkg.connect(s.custodians[1]!).answerComplaint(epoch, 1, owed + 1n),
    ).to.be.revertedWithCustomError(s.dkg, 'InvalidRevealedShare');
    await s.dkg.connect(s.custodians[1]!).answerComplaint(epoch, 1, owed);
    await time.increase(101);
    const stakeBefore = (await s.custody.custodians(s.custodians[2]!.address)).stake;
    await expect(s.dkg.finalize(epoch))
      .to.emit(s.dkg, 'DealerDisqualified')
      .withArgs(epoch, 3, s.custodians[2]!.address);
    expect((await s.custody.custodians(s.custodians[2]!.address)).stake).to.equal(
      stakeBefore - SLASH,
    );
    const e = await s.dkg.getEpoch(epoch);
    expect(e.qualifiedCount).to.equal(3); // dealers 1, 2, 4
    expect(pairToHex(await s.dkg.groupPublicKey(epoch))).to.equal(
      dkgGroupPublicKey([
        dealings[0]!.commitments,
        dealings[1]!.commitments,
        dealings[3]!.commitments,
      ]),
    );
  });

  it('fast path: 5 posts + 5 acknowledgements finalize immediately; a complaint blocks the fast path', async function () {
    const s = await deployAll();
    await s.dkg.openEpoch(3600, 3600, 3600);
    const epoch = await s.dkg.currentEpoch();
    const dealings = [1, 2, 3, 4, 5].map((i) => dkgCreateDealing(i, 5, 3));
    for (let i = 0; i < 4; i++) {
      await s.dkg
        .connect(s.custodians[i]!)
        .postCommitments(epoch, dealings[i]!.commitments.map(pointToPair) as never);
    }
    await expect(
      s.dkg.connect(s.custodians[0]!).acknowledgeShares(epoch),
    ).to.be.revertedWithCustomError(s.dkg, 'NotAllPosted');
    await s.dkg
      .connect(s.custodians[4]!)
      .postCommitments(epoch, dealings[4]!.commitments.map(pointToPair) as never);
    for (let i = 0; i < 4; i++) await s.dkg.connect(s.custodians[i]!).acknowledgeShares(epoch);
    await expect(s.dkg.finalize(epoch)).to.be.revertedWithCustomError(s.dkg, 'WrongPhase');
    await s.dkg.connect(s.custodians[4]!).acknowledgeShares(epoch);
    await expect(s.dkg.finalize(epoch)).to.emit(s.dkg, 'EpochFinalized');
    expect(pairToHex(await s.dkg.groupPublicKey(epoch))).to.equal(
      dkgGroupPublicKey(dealings.map((d) => d.commitments)),
    );
  });

  it('refuses to finalize with fewer than 3 qualified dealers', async function () {
    const s = await deployAll();
    await s.dkg.openEpoch(10, 10, 10);
    const epoch = await s.dkg.currentEpoch();
    for (let i = 0; i < 2; i++) {
      await s.dkg
        .connect(s.custodians[i]!)
        .postCommitments(
          epoch,
          dkgCreateDealing(i + 1, 5, 3).commitments.map(pointToPair) as never,
        );
    }
    await time.increase(31);
    await expect(s.dkg.finalize(epoch)).to.be.revertedWithCustomError(s.dkg, 'NotEnoughQualified');
  });
});

describe('PaperGuard v2 — double-lock config & unlock-piece fraud proofs', function () {
  it('configures an exam only in Draft, with a bonded centre set and a round after the custodian window', async function () {
    const s = await deployAll();
    const { epoch } = await runCeremony(s);
    const { beaconId } = await registerBeacon(s);
    const now = BigInt(await time.latest());
    await s.registry.createExam(
      1n,
      label('p'),
      1,
      3,
      now + 1000n,
      now + 2000n,
      now + 4000n,
      now + 8000n,
    );
    const goodRound = await s.doubleLock.roundAt(beaconId, now + 3000n);
    await expect(s.doubleLock.configureExam(1n, epoch, beaconId, goodRound))
      .to.be.revertedWithCustomError(s.doubleLock, 'CentreNotBonded')
      .withArgs(0);
    await bondAllCentres(s);
    const tooEarly = await s.doubleLock.roundAt(beaconId, now + 1500n);
    await expect(
      s.doubleLock.configureExam(1n, epoch, beaconId, tooEarly),
    ).to.be.revertedWithCustomError(s.doubleLock, 'RoundOutsideAllowedRange');
    await expect(
      s.doubleLock.configureExam(1n, 99n, beaconId, goodRound),
    ).to.be.revertedWithCustomError(s.doubleLock, 'DkgNotFinalized');
    await s.doubleLock.configureExam(1n, epoch, beaconId, goodRound);
    await expect(
      s.doubleLock.configureExam(1n, epoch, beaconId, goodRound),
    ).to.be.revertedWithCustomError(s.doubleLock, 'AlreadyConfigured');
    await expect(
      s.doubleLock.connect(s.outsider).registerBeacon(label('x'), `0x${'11'.repeat(96)}`, 1, 3),
    ).to.be.revertedWithCustomError(s.doubleLock, 'AccessControlUnauthorizedAccount');
  });

  it('verifies real unlock pieces on-chain and slashes a custodian who signs a false one', async function () {
    const s = await deployAll();
    const { epoch, dealings, shares } = await runCeremony(s);
    const { beaconId } = await registerBeacon(s);
    await bondAllCentres(s);
    const examId = 202601n;
    await createV2Exam(s, examId, epoch, beaconId);
    const pk = dkgGroupPublicKey(dealings.map((d) => d.commitments));
    const ct = thresholdEncrypt(pk, new Uint8Array(32).fill(7), utf8ToBytes('ctx'));

    const network = await ethers.provider.getNetwork();
    const domain = {
      name: 'PaperGuardUnlockPiece',
      version: '1',
      chainId: network.chainId,
      verifyingContract: await s.disputes.getAddress(),
    };
    const types = {
      UnlockPiece: [
        { name: 'examId', type: 'uint256' },
        { name: 'centreIndex', type: 'uint16' },
        { name: 'sectionIndex', type: 'uint8' },
        { name: 'ux', type: 'uint256' },
        { name: 'uy', type: 'uint256' },
        { name: 'dx', type: 'uint256' },
        { name: 'dy', type: 'uint256' },
        { name: 'c', type: 'uint256' },
        { name: 'z', type: 'uint256' },
      ],
    };
    const toPiece = (p: ReturnType<typeof partialDecrypt>) => {
      const [ux, uy] = pointToPair(ct.U);
      const [dx, dy] = pointToPair(p.D);
      return {
        examId,
        centreIndex: 0,
        sectionIndex: 0,
        u: [ux, uy],
        d: [dx, dy],
        c: BigInt(p.proof.c),
        z: BigInt(p.proof.z),
      };
    };
    const sign = (who: HardhatEthersSigner, piece: ReturnType<typeof toPiece>) =>
      who.signTypedData(domain, types, {
        examId: piece.examId,
        centreIndex: piece.centreIndex,
        sectionIndex: piece.sectionIndex,
        ux: piece.u[0],
        uy: piece.u[1],
        dx: piece.d[0],
        dy: piece.d[1],
        c: piece.c,
        z: piece.z,
      });

    // honest pieces verify on-chain for every custodian
    for (let j = 1; j <= 5; j++) {
      const piece = toPiece(partialDecrypt(j, shares.get(j)!, ct.U));
      expect(await s.disputes.isPieceValid(piece as never, s.custodians[j - 1]!.address)).to.equal(
        true,
      );
    }
    const honest = toPiece(partialDecrypt(1, shares.get(1)!, ct.U));
    await expect(
      s.disputes.disputePiece(
        honest as never,
        s.custodians[0]!.address,
        await sign(s.custodians[0]!, honest),
      ),
    ).to.be.revertedWithCustomError(s.disputes, 'PieceIsValid');

    // custodian 1 signs a piece computed with the wrong key → provably false
    const bad = toPiece(partialDecrypt(1, shares.get(2)!, ct.U));
    expect(await s.disputes.isPieceValid(bad as never, s.custodians[0]!.address)).to.equal(false);
    await expect(
      s.disputes.disputePiece(
        bad as never,
        s.custodians[0]!.address,
        await sign(s.custodians[1]!, bad),
      ),
    ).to.be.revertedWithCustomError(s.disputes, 'BadCustodianSignature');
    const before = (await s.custody.custodians(s.custodians[0]!.address)).stake;
    await expect(
      s.disputes.disputePiece(
        bad as never,
        s.custodians[0]!.address,
        await sign(s.custodians[0]!, bad),
      ),
    )
      .to.emit(s.disputes, 'InvalidUnlockPieceProven')
      .withArgs(examId, 0, 0, s.custodians[0]!.address, SLASH);
    expect((await s.custody.custodians(s.custodians[0]!.address)).stake).to.equal(before - SLASH);
    await expect(
      s.disputes.disputePiece(
        bad as never,
        s.custodians[0]!.address,
        await sign(s.custodians[0]!, bad),
      ),
    ).to.be.revertedWithCustomError(s.disputes, 'AlreadySlashedForPiece');

    // disclosure cap: a second bad piece is accepted, a third is refused
    const bad2 = toPiece(partialDecrypt(2, shares.get(3)!, ct.U));
    await s.disputes.disputePiece(
      bad2 as never,
      s.custodians[1]!.address,
      await sign(s.custodians[1]!, bad2),
    );
    const bad3 = toPiece(partialDecrypt(3, shares.get(4)!, ct.U));
    await expect(
      s.disputes.disputePiece(
        bad3 as never,
        s.custodians[2]!.address,
        await sign(s.custodians[2]!, bad3),
      ),
    ).to.be.revertedWithCustomError(s.disputes, 'DisclosureLimitReached');
  });
});

describe('PaperGuard v2 — centre Opening Committee (CentreOpening)', function () {
  it('requires the Board Observer + 2 staff, after the release time, once', async function () {
    const s = await deployAll();
    const { epoch } = await runCeremony(s);
    const { beaconId } = await registerBeacon(s);
    await bondAllCentres(s);
    const examId = 7001n;
    const ex = await createV2Exam(s, examId, epoch, beaconId);

    const committee = createOpeningCommittee([
      { role: 'centre_superintendent', name: 'Superintendent' },
      { role: 'deputy_superintendent', name: 'Deputy' },
      { role: 'board_observer', name: 'Observer' },
      { role: 'senior_invigilator', name: 'Inv A' },
      { role: 'senior_invigilator', name: 'Inv B' },
    ]);
    const members = committee.publicRecord.members.map((m) => m.signerAddress) as [
      string,
      string,
      string,
      string,
      string,
    ];
    await expect(
      s.opening
        .connect(s.outsider)
        .proposeCommittee(0, committee.publicRecord.centrePublicKey, members, 2),
    ).to.be.revertedWithCustomError(s.opening, 'NotCentreAccount');
    await s.opening
      .connect(s.centres[0]!)
      .proposeCommittee(0, committee.publicRecord.centrePublicKey, members, 2);
    await expect(
      s.opening.connect(s.centres[0]!).approveCommittee(0),
    ).to.be.revertedWithCustomError(s.opening, 'AccessControlUnauthorizedAccount');
    await expect(s.opening.approveCommittee(0)).to.emit(s.opening, 'CommitteeApproved');
    expect(await s.opening.committeeKey(0)).to.equal(committee.publicRecord.centrePublicKey);

    const network = await ethers.provider.getNetwork();
    const domain = {
      name: 'PaperGuardCentreOpening',
      version: '1',
      chainId: network.chainId,
      verifyingContract: await s.opening.getAddress(),
    };
    const types = {
      PaperOpening: [
        { name: 'examId', type: 'uint256' },
        { name: 'centreIndex', type: 'uint16' },
        { name: 'round', type: 'uint64' },
        { name: 'openedAt', type: 'uint64' },
        { name: 'committeeVersion', type: 'uint32' },
      ],
    };
    const sigs = (creds: CommitteeCredential[], openedAt: bigint) =>
      Promise.all(
        creds.map((c) =>
          new ethers.Wallet(ethers.hexlify(c.signerPrivateKey)).signTypedData(domain, types, {
            examId,
            centreIndex: 0,
            round: ex.round,
            openedAt,
            committeeVersion: 1,
          }),
        ),
      );
    const by = (...idx: number[]) =>
      committee.credentials.filter((c) => idx.includes(c.memberIndex));

    // not yet released
    await expect(
      s.opening.recordOpening(
        examId,
        0,
        ex.round,
        ex.releaseTime,
        await sigs(by(1, 2, 3), ex.releaseTime),
      ),
    ).to.be.revertedWithCustomError(s.opening, 'OpenedInFuture');
    await releaseExam(s, examId, ex.wStart);
    await time.increaseTo(ex.releaseTime + 60n);
    const openedAt = ex.releaseTime + 30n;

    await expect(
      s.opening.recordOpening(
        examId,
        0,
        ex.round,
        ex.releaseTime - 1n,
        await sigs(by(1, 2, 3), ex.releaseTime - 1n),
      ),
    ).to.be.revertedWithCustomError(s.opening, 'OpenedBeforeReleaseTime');
    await expect(
      s.opening.recordOpening(
        examId,
        0,
        ex.round + 1n,
        openedAt,
        await sigs(by(1, 2, 3), openedAt),
      ),
    ).to.be.revertedWithCustomError(s.opening, 'WrongRound');
    // all 4 staff, no observer
    await expect(
      s.opening.recordOpening(examId, 0, ex.round, openedAt, await sigs(by(1, 2, 4, 5), openedAt)),
    ).to.be.revertedWithCustomError(s.opening, 'ObserverSignatureMissing');
    // observer + 1 staff (duplicated signature does not count twice)
    const two = await sigs(by(3, 1), openedAt);
    await expect(
      s.opening.recordOpening(examId, 0, ex.round, openedAt, [...two, two[1]!]),
    ).to.be.revertedWithCustomError(s.opening, 'QuorumNotMet');
    // observer + 2 staff
    await expect(
      s.opening.recordOpening(examId, 0, ex.round, openedAt, await sigs(by(1, 3, 5), openedAt)),
    )
      .to.emit(s.opening, 'PaperOpened')
      .withArgs(examId, 0, openedAt, 0b10101, 1, [members[0], members[2], members[4]]);
    const rec = await s.opening.getOpening(examId, 0);
    expect(rec.recorded).to.equal(true);
    await expect(
      s.opening.recordOpening(examId, 0, ex.round, openedAt, await sigs(by(1, 3, 5), openedAt)),
    ).to.be.revertedWithCustomError(s.opening, 'AlreadyRecorded');
  });
});

describe('PaperGuard v2 — leak bounty (LeakBounty)', function () {
  async function setup() {
    const s = await deployAll();
    const { epoch } = await runCeremony(s);
    const { beaconId } = await registerBeacon(s);
    await bondAllCentres(s);
    await s.bounty.fundPool({ value: ETH('3') });
    const examId = 9001n;
    const ex = await createV2Exam(s, examId, epoch, beaconId);
    const network = await ethers.provider.getNetwork();
    const domain = {
      name: 'PaperGuardLeakBounty',
      version: '1',
      chainId: network.chainId,
      verifyingContract: await s.bounty.getAddress(),
    };
    return { s, ex, examId, domain };
  }

  type Ctx = Awaited<ReturnType<typeof setup>>;

  async function report(ctx: Ctx, leakText: string) {
    const reporter = ethers.Wallet.createRandom();
    const leakDigest = ethers.sha256(ethers.toUtf8Bytes(leakText));
    const salt = ethers.hexlify(ethers.randomBytes(32));
    const commitment = ethers.keccak256(
      coder.encode(
        ['uint256', 'bytes32', 'bytes32', 'address'],
        [ctx.examId, leakDigest, salt, reporter.address],
      ),
    );
    // relayed by an outsider (the board's gas-paying API) — reporter needs no ETH
    const tx = await ctx.s.bounty.connect(ctx.s.outsider).commitLeak(ctx.examId, commitment);
    const rc = await tx.wait();
    const ev = rc!.logs
      .map((l) => ctx.s.bounty.interface.parseLog(l))
      .find((e) => e?.name === 'LeakCommitted')!;
    const reportId = ev.args.reportId as bigint;
    const evidenceHash = label(`evidence-${leakText}`);
    const sig = await reporter.signTypedData(
      ctx.domain,
      {
        Reveal: [
          { name: 'reportId', type: 'uint256' },
          { name: 'leakDigest', type: 'bytes32' },
          { name: 'evidenceHash', type: 'bytes32' },
        ],
      },
      { reportId, leakDigest, evidenceHash },
    );
    return { reporter, leakDigest, salt, reportId, evidenceHash, sig };
  }

  async function reveal(ctx: Ctx, r: Awaited<ReturnType<typeof report>>) {
    await ctx.s.bounty
      .connect(ctx.s.outsider)
      .revealLeak(r.reportId, r.leakDigest, r.salt, r.reporter.address, r.evidenceHash, r.sig);
  }

  async function attest(
    ctx: Ctx,
    reportId: bigint,
    seatIdx: number,
    signers: HardhatEthersSigner[],
  ) {
    const seat = ctx.ex.seats[seatIdx]!;
    const claim = {
      reportId,
      centreIndex: seat.centreIndex,
      seatHash: seat.seatHash,
      codewordDigest: seat.codewordDigest,
      scoreMilli: 8941,
    };
    const types = {
      TraceClaim: [
        { name: 'reportId', type: 'uint256' },
        { name: 'centreIndex', type: 'uint16' },
        { name: 'seatHash', type: 'bytes32' },
        { name: 'codewordDigest', type: 'bytes32' },
        { name: 'scoreMilli', type: 'uint32' },
      ],
    };
    const sigs = await Promise.all(signers.map((a) => a.signTypedData(ctx.domain, types, claim)));
    return ctx.s.bounty.attestTrace(claim, ctx.ex.tree.getProof(seatIdx), sigs);
  }

  async function ruling(
    ctx: Ctx,
    reportId: bigint,
    upheld: boolean,
    signers: HardhatEthersSigner[],
  ) {
    const types = {
      Ruling: [
        { name: 'reportId', type: 'uint256' },
        { name: 'upheld', type: 'bool' },
      ],
    };
    return Promise.all(
      signers.map((a) => a.signTypedData(ctx.domain, types, { reportId, upheld })),
    );
  }

  it('leak before release time: breach alert, no centre slashed, reward paid from the pool to an address the reporter chooses', async function () {
    const ctx = await setup();
    const { s } = ctx;
    const r = await report(ctx, 'leak found the night before');
    // front-running / copying a reveal with another reporter address fails
    const thief = ethers.Wallet.createRandom();
    await expect(
      s.bounty.revealLeak(r.reportId, r.leakDigest, r.salt, thief.address, r.evidenceHash, r.sig),
    ).to.be.revertedWithCustomError(s.bounty, 'CommitmentMismatch');
    await reveal(ctx, r);
    // one auditor alone cannot attest
    await expect(attest(ctx, r.reportId, 1, [s.auditors[0]!])).to.be.revertedWithCustomError(
      s.bounty,
      'QuorumNotMet',
    );
    await expect(attest(ctx, r.reportId, 1, [s.auditors[0]!, s.auditors[2]!]))
      .to.emit(s.bounty, 'BreachAlert')
      .withArgs(ctx.examId, 0, r.reportId);
    await expect(
      s.bounty.connect(s.centres[0]!).challenge(r.reportId, { value: PARAMS.challengeBond }),
    ).to.be.revertedWithCustomError(s.bounty, 'NothingToChallenge');
    await expect(s.bounty.finalize(r.reportId)).to.be.revertedWithCustomError(
      s.bounty,
      'ChallengeWindowOpen',
    );
    await time.increase(PARAMS.challengeWindow + 1);
    await expect(s.bounty.finalize(r.reportId))
      .to.emit(s.bounty, 'ReportFinalized')
      .withArgs(r.reportId, 0, 1, 0, PARAMS.rewardPreRelease, false);
    expect(await s.bounty.bonds(0)).to.equal(PARAMS.centreBond);

    const payTo = ethers.Wallet.createRandom().address;
    const claimSig = await r.reporter.signTypedData(
      ctx.domain,
      {
        Claim: [
          { name: 'reportId', type: 'uint256' },
          { name: 'payTo', type: 'address' },
        ],
      },
      { reportId: r.reportId, payTo },
    );
    await expect(s.bounty.claimReward(r.reportId, payTo, claimSig)).to.changeEtherBalance(
      payTo,
      PARAMS.rewardPreRelease,
    );
    await expect(s.bounty.claimReward(r.reportId, payTo, claimSig)).to.be.revertedWithCustomError(
      s.bounty,
      'AlreadyClaimed',
    );
  });

  it('leak between release and start: full deposit slashed, challenge upheld, duplicate reports not paid twice', async function () {
    const ctx = await setup();
    const { s, ex } = ctx;
    await releaseExam(s, ctx.examId, ex.wStart);
    await time.increaseTo(ex.releaseTime + 100n);
    const r1 = await report(ctx, 'leak at 09:20');
    const r2 = await report(ctx, 'same leak forwarded');
    await reveal(ctx, r1);
    await reveal(ctx, r2);
    // anti-framing: a seat that was never committed cannot be accused
    const fake = {
      reportId: r1.reportId,
      centreIndex: 2,
      seatHash: label('innocent'),
      codewordDigest: label('x'),
      scoreMilli: 1,
    };
    const t = {
      TraceClaim: [
        { name: 'reportId', type: 'uint256' },
        { name: 'centreIndex', type: 'uint16' },
        { name: 'seatHash', type: 'bytes32' },
        { name: 'codewordDigest', type: 'bytes32' },
        { name: 'scoreMilli', type: 'uint32' },
      ],
    };
    const fakeSigs = await Promise.all(
      s.auditors.slice(0, 2).map((a) => a.signTypedData(ctx.domain, t, fake)),
    );
    await expect(
      s.bounty.attestTrace(fake, ex.tree.getProof(9), fakeSigs),
    ).to.be.revertedWithCustomError(s.bounty, 'SeatNotInCommittedRoot');

    await expect(attest(ctx, r1.reportId, 5, s.auditors.slice(0, 2)))
      .to.emit(s.bounty, 'AbortRecommended')
      .withArgs(ctx.examId, 1, r1.reportId);
    await attest(ctx, r2.reportId, 6, s.auditors.slice(1, 3));
    expect(await s.bounty.pendingAgainst(1)).to.equal(2);

    // centre 1 challenges; grievance committee upholds the accusation (bond forfeited)
    await expect(
      s.bounty.connect(s.centres[0]!).challenge(r1.reportId, { value: PARAMS.challengeBond }),
    ).to.be.revertedWithCustomError(s.bounty, 'NotCentreAccount');
    await s.bounty.connect(s.centres[1]!).challenge(r1.reportId, { value: PARAMS.challengeBond });
    await expect(
      s.bounty.resolveChallenge(
        r1.reportId,
        true,
        await ruling(ctx, r1.reportId, true, s.grievance.slice(0, 1)),
      ),
    ).to.be.revertedWithCustomError(s.bounty, 'QuorumNotMet');
    const poolBefore = await s.bounty.bountyPool();
    await s.bounty.resolveChallenge(
      r1.reportId,
      true,
      await ruling(ctx, r1.reportId, true, s.grievance.slice(1, 3)),
    );
    await expect(s.bounty.finalize(r1.reportId))
      .to.emit(s.bounty, 'ReportFinalized')
      .withArgs(r1.reportId, 1, 2, PARAMS.centreBond, PARAMS.rewardPreStart, false);
    const rest = PARAMS.centreBond - PARAMS.rewardPreStart;
    expect(await s.bounty.bountyPool()).to.equal(
      poolBefore + PARAMS.challengeBond + (rest * 2000n) / 10000n,
    );
    expect(await s.bounty.treasuryBalance()).to.equal(rest - (rest * 2000n) / 10000n);
    expect(await s.bounty.bonds(1)).to.equal(0);

    await time.increase(PARAMS.challengeWindow + 1);
    await expect(s.bounty.finalize(r2.reportId))
      .to.emit(s.bounty, 'ReportFinalized')
      .withArgs(r2.reportId, 1, 2, 0, 0, true);
    expect((await s.bounty.getReport(r2.reportId)).state).to.equal(7); // Duplicate
    expect(await s.bounty.pendingAgainst(1)).to.equal(0);

    await expect(s.bounty.connect(s.outsider).claimTreasury()).to.be.revertedWithCustomError(
      s.bounty,
      'OnlyTreasury',
    );
    await expect(s.bounty.connect(s.treasury).claimTreasury()).to.changeEtherBalance(
      s.treasury,
      rest - (rest * 2000n) / 10000n,
    );
  });

  it('leak during the exam: partial slash; an overturned challenge refunds the centre and rejects the report', async function () {
    const ctx = await setup();
    const { s, ex } = ctx;
    await releaseExam(s, ctx.examId, ex.wStart);
    await time.increaseTo(ex.start + 60n);
    const r1 = await report(ctx, 'photo during exam, retyped');
    const r2 = await report(ctx, 'disputed accusation');
    await reveal(ctx, r1);
    await reveal(ctx, r2);
    await attest(ctx, r1.reportId, 9, s.auditors.slice(0, 2)); // centre 2
    await attest(ctx, r2.reportId, 2, s.auditors.slice(0, 2)); // centre 0

    // bond withdrawal is blocked while an exam is active / reports are pending
    await expect(
      s.bounty.connect(s.centres[0]!).withdrawCentreBond(0, 1n),
    ).to.be.revertedWithCustomError(s.bounty, 'StakeLockedDuringActiveExam');

    await s.bounty.connect(s.centres[0]!).challenge(r2.reportId, { value: PARAMS.challengeBond });
    await expect(
      s.bounty.resolveChallenge(
        r2.reportId,
        false,
        await ruling(ctx, r2.reportId, false, s.grievance.slice(0, 2)),
      ),
    ).to.changeEtherBalance(s.centres[0]!, PARAMS.challengeBond);
    expect((await s.bounty.getReport(r2.reportId)).state).to.equal(6); // Rejected
    expect(await s.bounty.bonds(0)).to.equal(PARAMS.centreBond);

    await time.increase(PARAMS.challengeWindow + 1);
    await expect(s.bounty.finalize(r1.reportId))
      .to.emit(s.bounty, 'ReportFinalized')
      .withArgs(r1.reportId, 2, 3, PARAMS.slashDuringExam, PARAMS.rewardDuringExam, false);
    expect(await s.bounty.bonds(2)).to.equal(PARAMS.centreBond - PARAMS.slashDuringExam);
  });

  it('rejects fake reports by auditor quorum and refuses reports made after the exam ended', async function () {
    const ctx = await setup();
    const { s, ex } = ctx;
    const r = await report(ctx, 'not a real leak');
    await reveal(ctx, r);
    const types = {
      Rejection: [
        { name: 'reportId', type: 'uint256' },
        { name: 'fake', type: 'bool' },
      ],
    };
    const sigs = await Promise.all(
      s.auditors
        .slice(0, 2)
        .map((a) => a.signTypedData(ctx.domain, types, { reportId: r.reportId, fake: true })),
    );
    await expect(s.bounty.rejectReport(r.reportId, true, sigs))
      .to.emit(s.bounty, 'ReportRejected')
      .withArgs(r.reportId, true);

    await releaseExam(s, ctx.examId, ex.wStart);
    await time.increaseTo(ex.end + 1n);
    const late = await report(ctx, 'published after exam');
    await reveal(ctx, late);
    await expect(
      attest(ctx, late.reportId, 0, s.auditors.slice(0, 2)),
    ).to.be.revertedWithCustomError(s.bounty, 'ReportAfterExamEnd');
    await expect(s.bounty.commitLeak(424242n, label('c'))).to.be.revertedWithCustomError(
      s.bounty,
      'NotDoubleLockExam',
    );
  });
});
