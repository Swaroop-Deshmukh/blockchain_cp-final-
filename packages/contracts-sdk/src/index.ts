import {
  Contract,
  ContractFactory,
  Interface,
  JsonRpcProvider,
  NonceManager,
  Wallet,
  type ContractRunner,
  type Signer,
} from 'ethers';
export { JsonRpcProvider, NonceManager, Wallet };
export { encryptKeystoreJson, id as keccakId } from 'ethers';
import {
  AuditLogArtifact,
  CentreOpeningArtifact,
  CustodianDkgArtifact,
  CustodyRegistryArtifact,
  DoubleLockRegistryArtifact,
  ExamRegistryArtifact,
  ExamReleaseArtifact,
  LeakBountyArtifact,
  MerkleVerifierArtifact,
  UnlockDisputesArtifact,
} from './abis.js';

export * from './abis.js';
export * from './v2.js';

export interface ProtocolAddresses {
  chainId: number;
  custodyRegistry: string;
  examRegistry: string;
  examRelease: string;
  auditLog: string;
  merkleVerifier: string;
  /** v2 (double-lock + opening committee + leak bounty); absent on v1-only deployments. */
  custodianDkg?: string;
  doubleLockRegistry?: string;
  unlockDisputes?: string;
  centreOpening?: string;
  leakBounty?: string;
  /** keccak256 id of the time beacon registered on DoubleLockRegistry (set by bootstrap). */
  beaconId?: string;
}

export interface LeakBountyParams {
  centreBond: bigint;
  slashDuringExam: bigint;
  rewardPreRelease: bigint;
  rewardPreStart: bigint;
  rewardDuringExam: bigint;
  challengeBond: bigint;
  challengeWindow: number;
  poolShareBps: number;
}

/** Published penalty and reward schedule (design doc section 5.4); demo values in ETH. */
export const DEFAULT_LEAK_BOUNTY_PARAMS: LeakBountyParams = {
  centreBond: 5n * 10n ** 18n,
  slashDuringExam: 15n * 10n ** 17n,
  rewardPreRelease: 15n * 10n ** 17n,
  rewardPreStart: 15n * 10n ** 17n,
  rewardDuringExam: 5n * 10n ** 17n,
  challengeBond: 5n * 10n ** 17n,
  challengeWindow: 72 * 3600,
  poolShareBps: 2000,
};

export interface DeployV2Options {
  auditors: [string, string, string];
  grievanceCommittee: [string, string, string];
  params?: LeakBountyParams;
  dkgDisqualificationPenaltyWei?: bigint;
  invalidPiecePenaltyWei?: bigint;
}

export interface DeployProtocolOptions {
  minStakeWei: bigint;
  slashPenaltyWei: bigint;
  treasury: string;
  auditor?: string;
  logger?: string;
  /** When set, also deploys and wires the v2 contracts. */
  v2?: DeployV2Options;
}

export interface ProtocolHandles {
  custodyRegistry: Contract;
  examRegistry: Contract;
  examRelease: Contract;
  auditLog: Contract;
  merkleVerifier: Contract;
  custodianDkg?: Contract;
  doubleLockRegistry?: Contract;
  unlockDisputes?: Contract;
  centreOpening?: Contract;
  leakBounty?: Contract;
}

export interface V2Handles {
  custodianDkg: Contract;
  doubleLockRegistry: Contract;
  unlockDisputes: Contract;
  centreOpening: Contract;
  leakBounty: Contract;
}

/** Returns the v2 contract handles or throws a clear error on a v1-only deployment. */
export function requireV2(handles: ProtocolHandles): V2Handles {
  const { custodianDkg, doubleLockRegistry, unlockDisputes, centreOpening, leakBounty } = handles;
  if (!custodianDkg || !doubleLockRegistry || !unlockDisputes || !centreOpening || !leakBounty) {
    throw new Error('v2 contracts are not deployed (deployments file has no v2 addresses)');
  }
  return { custodianDkg, doubleLockRegistry, unlockDisputes, centreOpening, leakBounty };
}

export interface DeployProtocolResult {
  addresses: ProtocolAddresses;
  contracts: ProtocolHandles;
  txHashes: string[];
}

export async function deployProtocol(
  deployer: Signer,
  options: DeployProtocolOptions,
): Promise<DeployProtocolResult> {
  const managedDeployer = deployer instanceof NonceManager ? deployer : new NonceManager(deployer);
  const txHashes: string[] = [];
  const adminAddr = await managedDeployer.getAddress();
  const network = await managedDeployer.provider?.getNetwork();
  const chainId = Number(network?.chainId ?? 31337n);

  const deployOne = async (
    artifact: { abi: readonly unknown[]; bytecode: string },
    ...args: unknown[]
  ): Promise<Contract> => {
    const factory = new ContractFactory(
      artifact.abi as ConstructorParameters<typeof ContractFactory>[0],
      artifact.bytecode,
      managedDeployer,
    );
    const contract = await factory.deploy(...args);
    const deployTx = contract.deploymentTransaction();
    if (deployTx) txHashes.push(deployTx.hash);
    await contract.waitForDeployment();
    return contract as unknown as Contract;
  };

  const custodyRegistry = await deployOne(
    CustodyRegistryArtifact,
    adminAddr,
    options.minStakeWei,
    options.treasury,
  );
  const custodyAddr = await custodyRegistry.getAddress();

  const examRegistry = await deployOne(ExamRegistryArtifact, adminAddr, custodyAddr);
  const registryAddr = await examRegistry.getAddress();

  const examRelease = await deployOne(
    ExamReleaseArtifact,
    adminAddr,
    registryAddr,
    custodyAddr,
    options.slashPenaltyWei,
  );
  const releaseAddr = await examRelease.getAddress();

  const auditLog = await deployOne(AuditLogArtifact, adminAddr);
  const auditAddr = await auditLog.getAddress();

  const merkleVerifier = await deployOne(MerkleVerifierArtifact);
  const merkleAddr = await merkleVerifier.getAddress();

  const grantAndTrack = async (contract: Contract, roleHex: string, target: string) => {
    const fn = contract.getFunction('grantRole');
    const tx = await fn(roleHex, target);
    txHashes.push(tx.hash);
    await tx.wait();
  };

  const examLockRole = (await custodyRegistry.getFunction('EXAM_LOCK_ROLE')()) as string;
  const slashingRole = (await custodyRegistry.getFunction('SLASHING_ROLE')()) as string;
  const lifecycleRole = (await examRegistry.getFunction('LIFECYCLE_ROLE')()) as string;

  await grantAndTrack(custodyRegistry, examLockRole, registryAddr);
  await grantAndTrack(custodyRegistry, slashingRole, releaseAddr);
  await grantAndTrack(examRegistry, lifecycleRole, releaseAddr);

  if (options.auditor) {
    const auditorRole = (await examRegistry.getFunction('AUDITOR_ROLE')()) as string;
    await grantAndTrack(examRegistry, auditorRole, options.auditor);
  }
  if (options.logger) {
    const loggerRole = (await auditLog.getFunction('LOGGER_ROLE')()) as string;
    await grantAndTrack(auditLog, loggerRole, options.logger);
  }

  const addresses: ProtocolAddresses = {
    chainId,
    custodyRegistry: custodyAddr,
    examRegistry: registryAddr,
    examRelease: releaseAddr,
    auditLog: auditAddr,
    merkleVerifier: merkleAddr,
  };
  const contracts: ProtocolHandles = {
    custodyRegistry,
    examRegistry,
    examRelease,
    auditLog,
    merkleVerifier,
  };

  if (options.v2) {
    const v2 = options.v2;
    const params = v2.params ?? DEFAULT_LEAK_BOUNTY_PARAMS;
    const custodianDkg = await deployOne(
      CustodianDkgArtifact,
      adminAddr,
      custodyAddr,
      v2.dkgDisqualificationPenaltyWei ?? options.slashPenaltyWei,
    );
    const dkgAddr = await custodianDkg.getAddress();
    const doubleLockRegistry = await deployOne(
      DoubleLockRegistryArtifact,
      adminAddr,
      registryAddr,
      dkgAddr,
    );
    const dlAddr = await doubleLockRegistry.getAddress();
    const unlockDisputes = await deployOne(
      UnlockDisputesArtifact,
      custodyAddr,
      dkgAddr,
      dlAddr,
      v2.invalidPiecePenaltyWei ?? options.slashPenaltyWei,
    );
    const centreOpening = await deployOne(
      CentreOpeningArtifact,
      adminAddr,
      custodyAddr,
      registryAddr,
      dlAddr,
    );
    const leakBounty = await deployOne(
      LeakBountyArtifact,
      adminAddr,
      registryAddr,
      custodyAddr,
      dlAddr,
      options.treasury,
      v2.auditors,
      v2.grievanceCommittee,
      params,
    );
    await grantAndTrack(custodyRegistry, slashingRole, dkgAddr);
    await grantAndTrack(custodyRegistry, slashingRole, await unlockDisputes.getAddress());
    const setBonds = await doubleLockRegistry.getFunction('setCentreBonds')(
      await leakBounty.getAddress(),
    );
    txHashes.push(setBonds.hash);
    await setBonds.wait();

    addresses.custodianDkg = dkgAddr;
    addresses.doubleLockRegistry = dlAddr;
    addresses.unlockDisputes = await unlockDisputes.getAddress();
    addresses.centreOpening = await centreOpening.getAddress();
    addresses.leakBounty = await leakBounty.getAddress();
    Object.assign(contracts, {
      custodianDkg,
      doubleLockRegistry,
      unlockDisputes,
      centreOpening,
      leakBounty,
    });
  }

  return { addresses, contracts, txHashes };
}

export function connectProtocol(
  runner: ContractRunner,
  addresses: ProtocolAddresses,
): ProtocolHandles {
  return {
    custodyRegistry: new Contract(
      addresses.custodyRegistry,
      CustodyRegistryArtifact.abi as ConstructorParameters<typeof Contract>[1],
      runner,
    ),
    examRegistry: new Contract(
      addresses.examRegistry,
      ExamRegistryArtifact.abi as ConstructorParameters<typeof Contract>[1],
      runner,
    ),
    examRelease: new Contract(
      addresses.examRelease,
      ExamReleaseArtifact.abi as ConstructorParameters<typeof Contract>[1],
      runner,
    ),
    auditLog: new Contract(
      addresses.auditLog,
      AuditLogArtifact.abi as ConstructorParameters<typeof Contract>[1],
      runner,
    ),
    merkleVerifier: new Contract(
      addresses.merkleVerifier,
      MerkleVerifierArtifact.abi as ConstructorParameters<typeof Contract>[1],
      runner,
    ),
    custodianDkg: optionalContract(addresses.custodianDkg, CustodianDkgArtifact.abi, runner),
    doubleLockRegistry: optionalContract(
      addresses.doubleLockRegistry,
      DoubleLockRegistryArtifact.abi,
      runner,
    ),
    unlockDisputes: optionalContract(addresses.unlockDisputes, UnlockDisputesArtifact.abi, runner),
    centreOpening: optionalContract(addresses.centreOpening, CentreOpeningArtifact.abi, runner),
    leakBounty: optionalContract(addresses.leakBounty, LeakBountyArtifact.abi, runner),
  };
}

function optionalContract(
  address: string | undefined,
  abi: readonly unknown[],
  runner: ContractRunner,
): Contract | undefined {
  if (!address) return undefined;
  return new Contract(address, abi as ConstructorParameters<typeof Contract>[1], runner);
}

const ALL_INTERFACES = [
  new Interface(CustodyRegistryArtifact.abi as ConstructorParameters<typeof Interface>[0]),
  new Interface(ExamRegistryArtifact.abi as ConstructorParameters<typeof Interface>[0]),
  new Interface(ExamReleaseArtifact.abi as ConstructorParameters<typeof Interface>[0]),
  new Interface(AuditLogArtifact.abi as ConstructorParameters<typeof Interface>[0]),
  new Interface(CustodianDkgArtifact.abi as ConstructorParameters<typeof Interface>[0]),
  new Interface(DoubleLockRegistryArtifact.abi as ConstructorParameters<typeof Interface>[0]),
  new Interface(UnlockDisputesArtifact.abi as ConstructorParameters<typeof Interface>[0]),
  new Interface(CentreOpeningArtifact.abi as ConstructorParameters<typeof Interface>[0]),
  new Interface(LeakBountyArtifact.abi as ConstructorParameters<typeof Interface>[0]),
];

const LIFECYCLE_ENUM_NAMES = [
  'Draft',
  'Locked',
  'WindowOpen',
  'Released',
  'Running',
  'Closed',
  'Aborted',
  'Audited',
] as const;

export function decodeContractError(err: unknown): string {
  const e = err as {
    data?: string;
    info?: { error?: { data?: string } };
    shortMessage?: string;
    message?: string;
  };
  const rawData = e?.data ?? e?.info?.error?.data;
  if (typeof rawData === 'string' && rawData.startsWith('0x') && rawData.length >= 10) {
    for (const iface of ALL_INTERFACES) {
      try {
        const parsed = iface.parseError(rawData);
        if (parsed) {
          const base = `${parsed.name}(${parsed.args.map((a) => String(a)).join(', ')})`;
          if (parsed.name === 'ReleaseWindowNotStarted') {
            return `TooEarly: ${base}`;
          }
          if (parsed.name === 'ReleaseWindowClosed') {
            return `WindowClosed: ${base}`;
          }
          if (parsed.name === 'InvalidExamState') {
            const stateIdx = Number(parsed.args[0]);
            const stateName = LIFECYCLE_ENUM_NAMES[stateIdx] ?? String(stateIdx);
            const prefix = stateIdx <= 1 ? 'TooEarly: ' : '';
            return `${prefix}InvalidExamState(${stateName})`;
          }
          return base;
        }
      } catch {
        // try next interface
      }
    }
  }
  // ethers wraps unrecognised JSON-RPC errors as "could not coalesce error": surface the node's message
  const inner =
    (err as { error?: { message?: string }; info?: { error?: { message?: string } } }) ?? {};
  const nodeMessage = inner.error?.message ?? inner.info?.error?.message;
  if (e?.shortMessage === 'could not coalesce error' && nodeMessage) return nodeMessage;
  return e?.shortMessage ?? e?.message ?? String(err);
}
