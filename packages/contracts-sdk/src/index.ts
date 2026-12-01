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
import {
  AuditLogArtifact,
  CustodyRegistryArtifact,
  ExamRegistryArtifact,
  ExamReleaseArtifact,
  MerkleVerifierArtifact,
} from './abis.js';

export * from './abis.js';

export interface ProtocolAddresses {
  chainId: number;
  custodyRegistry: string;
  examRegistry: string;
  examRelease: string;
  auditLog: string;
  merkleVerifier: string;
}

export interface DeployProtocolOptions {
  minStakeWei: bigint;
  slashPenaltyWei: bigint;
  treasury: string;
  auditor?: string;
  logger?: string;
}

export interface ProtocolHandles {
  custodyRegistry: Contract;
  examRegistry: Contract;
  examRelease: Contract;
  auditLog: Contract;
  merkleVerifier: Contract;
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

  return {
    addresses: {
      chainId,
      custodyRegistry: custodyAddr,
      examRegistry: registryAddr,
      examRelease: releaseAddr,
      auditLog: auditAddr,
      merkleVerifier: merkleAddr,
    },
    contracts: {
      custodyRegistry,
      examRegistry,
      examRelease,
      auditLog,
      merkleVerifier,
    },
    txHashes,
  };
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
  };
}

const ALL_INTERFACES = [
  new Interface(CustodyRegistryArtifact.abi as ConstructorParameters<typeof Interface>[0]),
  new Interface(ExamRegistryArtifact.abi as ConstructorParameters<typeof Interface>[0]),
  new Interface(ExamReleaseArtifact.abi as ConstructorParameters<typeof Interface>[0]),
  new Interface(AuditLogArtifact.abi as ConstructorParameters<typeof Interface>[0]),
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
  return e?.shortMessage ?? e?.message ?? String(err);
}
