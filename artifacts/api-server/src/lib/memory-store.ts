import { randomUUID } from "node:crypto";
import { hasDatabaseUrl } from "@workspace/db";
import { hashPassword, verifyPassword } from "./passwords";
import {
  publishAuctionUpdate,
  type AuctionRealtimeUpdate,
} from "./auction-realtime";

type AuctionStatus = "live" | "ended" | "upcoming";
type BidSource =
  | "user_manual"
  | "user_automation"
  | "system_automation"
  | "system_admin";
type PackageId = "starter" | "value" | "popular" | "best";
type RedemptionStatus = "requested" | "processing" | "fulfilled" | "rejected";
type RedemptionUpdateStatus = Exclude<RedemptionStatus, "requested">;

interface MemoryUser {
  id: string;
  name: string;
  email: string;
  passwordHash: string | null;
  isDemo: boolean;
  balance: number;
  createdAt: Date;
  updatedAt: Date;
}

interface MemoryAuction {
  id: number;
  prizeAmountCents: number;
  status: AuctionStatus;
  bidCount: number;
  currentLeaderName: string;
  currentLeaderUserId: string | null;
  startedAt: Date | null;
  deadlineAt: Date | null;
  nextBotAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MemoryBid {
  id: number;
  auctionId: number;
  bidNumber: number;
  userId: string | null;
  bidderName: string;
  isAutomated: boolean;
  source: BidSource;
  createdAt: Date;
}

interface MemoryPackagePurchase {
  id: string;
  userId: string;
  packageId: PackageId;
  baseBids: number;
  bonusBids: number;
  amountCents: number;
  paymentProvider: string;
  source: "efi_bank_pix" | "simulated_pix";
  status: "pending" | "paid" | "failed" | "refunded";
  idempotencyKey: string;
  createdAt: Date;
  paidAt: Date | null;
}

interface MemoryPrize {
  id: string;
  auctionId: number;
  userId: string;
  prizeAmountCents: number;
  wonAt: Date;
}

interface MemoryRedemption {
  id: string;
  prizeId: string;
  userId: string;
  status: RedemptionStatus;
  notes: string | null;
  requestedAt: Date;
  processedAt: Date | null;
}

interface MemorySession {
  sessionId: string;
  userId: string;
  lastSeenAt: Date;
}

const auctionDurationMs = 15_000;
const historyPageSize = 12;
const initialPreviousAuctionCount = 2;
const initialNextAuctionCount = 1;
const demoEmail = "vitor@exemplo.com";

const bidderNames = [
  "Marina S.",
  "Lucas P.",
  "Ana C.",
  "Rafael M.",
  "Bia T.",
  "João V.",
  "Camila R.",
  "Pedro H.",
  "Larissa F.",
  "Thiago B.",
  "Julia N.",
  "Gustavo L.",
  "Fernanda A.",
  "Diego K.",
  "Letícia O.",
  "Bruno D.",
];

const packageSeeds: Array<{
  id: PackageId;
  baseBids: number;
  bonusBids: number;
  priceCents: number;
  label: string | null;
  sortOrder: number;
}> = [
  { id: "starter", baseBids: 10, bonusBids: 0, priceCents: 1000, label: "Para começar", sortOrder: 1 },
  { id: "value", baseBids: 20, bonusBids: 5, priceCents: 2000, label: null, sortOrder: 2 },
  { id: "popular", baseBids: 50, bonusBids: 20, priceCents: 5000, label: "Mais popular", sortOrder: 3 },
  { id: "best", baseBids: 100, bonusBids: 80, priceCents: 10000, label: "Melhor valor", sortOrder: 4 },
];

const upcomingPrizesCents = [50_000, 200_000, 100_000, 500_000, 100_000, 50_000, 200_000];

let fallbackForced = !hasDatabaseUrl;

export function isMemoryMode(): boolean {
  return fallbackForced;
}

export function enableMemoryFallback(): void {
  fallbackForced = true;
}

const users = new Map<string, MemoryUser>();
const usersByEmail = new Map<string, string>();
const sessions = new Map<string, MemorySession>();
const auctions: MemoryAuction[] = [];
const bidsByAuction = new Map<number, MemoryBid[]>();
const purchases: MemoryPackagePurchase[] = [];
const purchasesByIdempotency = new Map<string, MemoryPackagePurchase>();
const prizes: MemoryPrize[] = [];
const redemptions: MemoryRedemption[] = [];

let nextAuctionId = 1;
let nextBidRowId = 1;
let demoUserId: string | null = null;
const systemBidsEnabled = true;

function nameForBid(auctionId: number, bidNumber: number): string {
  const index =
    (Math.imul(bidNumber + auctionId * 977, 2654435761) >>> 0) %
    bidderNames.length;
  return bidderNames[index] ?? "Participante";
}

function seedAuction(input: {
  prizeAmountCents: number;
  status: AuctionStatus;
  startedAt: Date | null;
  deadlineAt: Date | null;
  nextBotAt: Date | null;
  bidCount: number;
  bidStartAt: Date;
}): void {
  const now = new Date();
  const id = nextAuctionId++;
  const auction: MemoryAuction = {
    id,
    prizeAmountCents: input.prizeAmountCents,
    status: input.status,
    bidCount: input.bidCount,
    currentLeaderName: "",
    currentLeaderUserId: null,
    startedAt: input.startedAt,
    deadlineAt: input.deadlineAt,
    nextBotAt: input.nextBotAt,
    createdAt: now,
    updatedAt: now,
  };
  auctions.push(auction);

  const list: MemoryBid[] = [];
  if (input.bidCount > 0) {
    const startMs = input.bidStartAt.getTime();
    for (let index = 0; index < input.bidCount; index += 1) {
      const bidderName = nameForBid(id, index + 1);
      list.push({
        id: nextBidRowId++,
        auctionId: id,
        bidNumber: index + 1,
        userId: null,
        bidderName,
        isAutomated: true,
        source: "system_automation",
        createdAt: new Date(startMs + ((index + 1) / input.bidCount) * 60_000),
      });
    }
    auction.currentLeaderName = list.at(-1)?.bidderName ?? "";
  }
  bidsByAuction.set(id, list);
}

export async function memoryEnsureDemoData(): Promise<string> {
  if (demoUserId && users.has(demoUserId)) {
    return demoUserId;
  }

  const now = new Date();
  const id = randomUUID();
  const demoUser: MemoryUser = {
    id,
    name: "Vitor Almeida",
    email: demoEmail,
    passwordHash: await hashPassword("lancecash123"),
    isDemo: true,
    balance: 25,
    createdAt: now,
    updatedAt: now,
  };
  users.set(id, demoUser);
  usersByEmail.set(demoEmail, id);
  demoUserId = id;

  if (auctions.length === 0) {
    const pastAuctions = [
      { prizeAmountCents: 50_000, minutesAgo: 41, bidCount: 40 },
      { prizeAmountCents: 200_000, minutesAgo: 24, bidCount: 32 },
      { prizeAmountCents: 100_000, minutesAgo: 9, bidCount: 24 },
    ];
    for (const item of pastAuctions) {
      const startedAt = new Date(now.getTime() - item.minutesAgo * 60_000);
      seedAuction({
        prizeAmountCents: item.prizeAmountCents,
        status: "ended",
        startedAt,
        deadlineAt: null,
        nextBotAt: null,
        bidCount: item.bidCount,
        bidStartAt: startedAt,
      });
    }

    const liveStartedAt = new Date(now.getTime() - 60_000);
    seedAuction({
      prizeAmountCents: 100_000,
      status: "live",
      startedAt: liveStartedAt,
      deadlineAt: new Date(now.getTime() + auctionDurationMs),
      nextBotAt: new Date(now.getTime() + 3_000),
      bidCount: 40,
      bidStartAt: liveStartedAt,
    });

    seedAuction({
      prizeAmountCents: upcomingPrizesCents[4] ?? 100_000,
      status: "upcoming",
      startedAt: null,
      deadlineAt: null,
      nextBotAt: null,
      bidCount: 0,
      bidStartAt: now,
    });
  }

  return id;
}

function getCurrentAuction(): MemoryAuction | undefined {
  const live = [...auctions].reverse().find((a) => a.status === "live");
  if (live) return live;
  return [...auctions].reverse().find((a) => a.status === "ended");
}

function toIso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function createRealtimeUpdate(
  auction: MemoryAuction,
  options: Partial<Omit<AuctionRealtimeUpdate, "type" | "auctionId" | "prize">> = {},
): AuctionRealtimeUpdate {
  return {
    type: "auction:update",
    auctionId: auction.id,
    prize: Math.round(auction.prizeAmountCents / 100),
    currentAuctionId: options.currentAuctionId ?? auction.id,
    status: options.status ?? auction.status,
    bidCount: options.bidCount ?? auction.bidCount,
    leader: options.leader ?? auction.currentLeaderName,
    startedAt: options.startedAt !== undefined ? options.startedAt : toIso(auction.startedAt),
    deadlineAt: options.deadlineAt !== undefined ? options.deadlineAt : toIso(auction.deadlineAt),
    serverTime: options.serverTime ?? new Date().toISOString(),
    bid: options.bid ?? null,
  };
}

function advanceCurrentAuction(): AuctionRealtimeUpdate | null {
  const auction = [...auctions].reverse().find((a) => a.status === "live");
  if (!auction || auction.bidCount === 0) return null;

  const now = new Date();
  if (auction.deadlineAt && now >= auction.deadlineAt) {
    auction.status = "ended";
    auction.deadlineAt = null;
    auction.nextBotAt = null;
    auction.updatedAt = now;

    if (
      auction.currentLeaderUserId &&
      !prizes.some((p) => p.auctionId === auction.id)
    ) {
      prizes.push({
        id: randomUUID(),
        auctionId: auction.id,
        userId: auction.currentLeaderUserId,
        prizeAmountCents: auction.prizeAmountCents,
        wonAt: now,
      });
    }
    return createRealtimeUpdate(auction, {
      status: "ended",
      deadlineAt: null,
      serverTime: now.toISOString(),
    });
  }

  if (!systemBidsEnabled || !auction.nextBotAt || now < auction.nextBotAt) {
    return null;
  }

  const bidNumber = auction.bidCount + 1;
  const bidderName =
    bidderNames[Math.floor(Math.random() * bidderNames.length)] ?? "Participante";
  const nextBotAt = new Date(now.getTime() + 2_500 + Math.random() * 18_500);
  const deadlineAt = new Date(now.getTime() + auctionDurationMs);

  const list = bidsByAuction.get(auction.id) ?? [];
  list.push({
    id: nextBidRowId++,
    auctionId: auction.id,
    bidNumber,
    userId: null,
    bidderName,
    isAutomated: true,
    source: "system_automation",
    createdAt: now,
  });
  bidsByAuction.set(auction.id, list);

  auction.bidCount = bidNumber;
  auction.currentLeaderName = bidderName;
  auction.currentLeaderUserId = null;
  auction.deadlineAt = deadlineAt;
  auction.nextBotAt = nextBotAt;
  auction.updatedAt = now;

  return createRealtimeUpdate(auction, {
    status: "live",
    bidCount: bidNumber,
    leader: bidderName,
    deadlineAt: deadlineAt.toISOString(),
    serverTime: now.toISOString(),
    bid: {
      number: bidNumber,
      leader: bidderName,
      createdAt: now.toISOString(),
    },
  });
}

function ensureUpcomingAuction(currentAuctionId?: number): AuctionRealtimeUpdate | null {
  if (auctions.some((a) => a.status === "upcoming")) return null;
  const latest = auctions.at(-1);
  const nextId = (latest?.id ?? 0) + 1;
  const prizeAmountCents =
    upcomingPrizesCents[nextId % upcomingPrizesCents.length] ?? 100_000;
  const now = new Date();
  const created: MemoryAuction = {
    id: nextAuctionId++,
    prizeAmountCents,
    status: "upcoming",
    bidCount: 0,
    currentLeaderName: "",
    currentLeaderUserId: null,
    startedAt: null,
    deadlineAt: null,
    nextBotAt: null,
    createdAt: now,
    updatedAt: now,
  };
  auctions.push(created);
  bidsByAuction.set(created.id, []);

  const activeId = currentAuctionId ?? getCurrentAuction()?.id ?? created.id;
  return createRealtimeUpdate(created, { currentAuctionId: activeId });
}

function openNextAuction(): AuctionRealtimeUpdate | null {
  const current = getCurrentAuction();
  if (!current || current.status !== "ended") return null;

  const nextAuction = auctions.find((a) => a.status === "upcoming");
  if (!nextAuction) return null;

  const now = new Date();
  nextAuction.status = "live";
  nextAuction.startedAt = now;
  nextAuction.deadlineAt = new Date(now.getTime() + auctionDurationMs);
  nextAuction.nextBotAt = null;
  nextAuction.updatedAt = now;

  return createRealtimeUpdate(nextAuction, {
    currentAuctionId: nextAuction.id,
    status: "live",
    bidCount: 0,
    leader: "",
    startedAt: now.toISOString(),
    deadlineAt: null,
    serverTime: now.toISOString(),
  });
}

export async function memoryAdvanceAuctions(): Promise<void> {
  await memoryEnsureDemoData();
  const events: AuctionRealtimeUpdate[] = [];
  const currentUpdate = advanceCurrentAuction();
  if (currentUpdate) events.push(currentUpdate);
  const scheduledUpdate = ensureUpcomingAuction(currentUpdate?.currentAuctionId);
  if (scheduledUpdate) events.push(scheduledUpdate);
  const openedUpdate = openNextAuction();
  if (openedUpdate) events.push(openedUpdate);
  const currentAuction = getCurrentAuction();
  const nextScheduledUpdate = ensureUpcomingAuction(currentAuction?.id);
  if (nextScheduledUpdate) events.push(nextScheduledUpdate);

  for (const update of events) publishAuctionUpdate(update);
}

function mapAuctionStates(
  list: MemoryAuction[],
  userId: string | null,
  currentAuctionId: number,
) {
  return list.map((auction) => {
    const allBids = bidsByAuction.get(auction.id) ?? [];
    const bidRecords = [...allBids].reverse().slice(0, historyPageSize);
    const usedBids =
      userId && auction.id === currentAuctionId
        ? allBids.filter((b) => b.userId === userId).length
        : 0;

    return {
      id: auction.id,
      prize: Math.round(auction.prizeAmountCents / 100),
      status: auction.status,
      bidCount: auction.bidCount,
      leader:
        userId !== null && auction.currentLeaderUserId === userId
          ? "Você"
          : auction.currentLeaderName,
      startedAt: toIso(auction.startedAt),
      deadlineAt:
        auction.status === "live" && auction.bidCount === 0
          ? null
          : toIso(auction.deadlineAt),
      usedBids,
      bids: bidRecords.map((bid) => ({
        number: bid.bidNumber,
        leader:
          userId !== null && bid.userId === userId ? "Você" : bid.bidderName,
        createdAt: bid.createdAt.toISOString(),
      })),
      historyHasMore: auction.bidCount > bidRecords.length,
    };
  });
}

export async function memoryReadState(userId: string) {
  await memoryEnsureDemoData();
  const currentAuction = getCurrentAuction();
  if (!currentAuction) throw new Error("Nenhum leilão está cadastrado.");

  const user = users.get(userId);
  const previousAll = auctions.filter((a) => a.id < currentAuction.id);
  const nextAll = auctions.filter((a) => a.id > currentAuction.id);
  const previousWindow = previousAll.slice(-initialPreviousAuctionCount);
  const nextWindow = nextAll.slice(0, initialNextAuctionCount);
  const auctionRows = [...previousWindow, currentAuction, ...nextWindow];

  const userPrizes = prizes
    .filter((p) => p.userId === userId)
    .sort((a, b) => a.wonAt.getTime() - b.wonAt.getTime());

  return {
    balance: user?.balance ?? 0,
    currentAuctionId: currentAuction.id,
    serverTime: new Date().toISOString(),
    user: user ? { name: user.name, email: user.email } : null,
    auctions: mapAuctionStates(auctionRows, userId, currentAuction.id),
    auctionPagination: {
      previousCursor: auctionRows[0]?.id ?? null,
      nextCursor: auctionRows.at(-1)?.id ?? null,
      hasPrevious: previousAll.length > initialPreviousAuctionCount,
      hasNext: nextAll.length > initialNextAuctionCount,
    },
    packages: packageSeeds.map((pack) => ({
      id: pack.id,
      bids: pack.baseBids,
      bonus: pack.bonusBids,
      price: Math.round(pack.priceCents / 100),
      label: pack.label,
    })),
    prizes: userPrizes.map((prize) => {
      const redemption = redemptions.find((r) => r.prizeId === prize.id);
      return {
        auctionId: prize.auctionId,
        prize: Math.round(prize.prizeAmountCents / 100),
        wonAt: prize.wonAt.toISOString(),
        redeemed: Boolean(redemption),
        redemptionStatus: redemption?.status ?? null,
      };
    }),
  };
}

export async function memoryReadPublicState() {
  const demoId = await memoryEnsureDemoData();
  const state = await memoryReadState(demoId);
  return {
    ...state,
    balance: 0,
    user: null,
    prizes: [],
    auctions: state.auctions.map((auction) => ({
      ...auction,
      leader: auction.leader === "Você" ? "Participante" : auction.leader,
      usedBids: 0,
      bids: auction.bids.map((bid) => ({
        ...bid,
        leader: bid.leader === "Você" ? "Participante" : bid.leader,
      })),
    })),
  };
}

export async function memoryReadAuctionPage(
  userId: string | null,
  direction: "previous" | "next",
  cursor: number,
  limit: number,
) {
  await memoryEnsureDemoData();
  const currentAuction = getCurrentAuction();
  if (!currentAuction) throw new Error("Nenhum leilão está cadastrado.");

  const matching =
    direction === "previous"
      ? auctions.filter((a) => a.id < cursor).reverse()
      : auctions.filter((a) => a.id > cursor);
  const hasMore = matching.length > limit;
  const pageRows = matching.slice(0, limit);
  if (direction === "previous") pageRows.reverse();

  const nextCursor =
    direction === "previous" ? pageRows[0]?.id : pageRows.at(-1)?.id;

  return {
    auctions: mapAuctionStates(pageRows, userId, currentAuction.id),
    direction,
    cursor: nextCursor ?? null,
    hasMore,
  };
}

export async function memoryReadOlderBids(
  userId: string | null,
  auctionId: number,
  before: number,
) {
  await memoryEnsureDemoData();
  const auction = auctions.find((a) => a.id === auctionId);
  if (!auction) return null;

  const list = (bidsByAuction.get(auctionId) ?? [])
    .filter((b) => b.bidNumber < before)
    .reverse()
    .slice(0, historyPageSize);
  const lastBid = list.at(-1);
  const hasMore = Boolean(lastBid && lastBid.bidNumber > 1);

  return {
    bids: list.map((bid) => ({
      number: bid.bidNumber,
      leader: userId !== null && bid.userId === userId ? "Você" : bid.bidderName,
      createdAt: bid.createdAt.toISOString(),
    })),
    nextBefore: hasMore ? (lastBid?.bidNumber ?? null) : null,
    hasMore,
  };
}

export async function memoryPlaceBid(userId: string, auctionId: number) {
  await memoryEnsureDemoData();
  const events: AuctionRealtimeUpdate[] = [];
  const lifecycleUpdate = advanceCurrentAuction();
  if (lifecycleUpdate) events.push(lifecycleUpdate);

  let current = getCurrentAuction();
  if (current?.status === "ended") {
    const openedUpdate = openNextAuction();
    if (openedUpdate) {
      events.push(openedUpdate);
      const scheduledUpdate = ensureUpcomingAuction(openedUpdate.currentAuctionId);
      if (scheduledUpdate) events.push(scheduledUpdate);
    }
    current = getCurrentAuction();
  }

  if (!current || current.id !== auctionId || current.status !== "live") {
    for (const ev of events) publishAuctionUpdate(ev);
    return { error: "Este leilão não está ao vivo." } as const;
  }
  if (current.currentLeaderUserId === userId) {
    for (const ev of events) publishAuctionUpdate(ev);
    return { error: "Você deu o último lance." } as const;
  }

  const user = users.get(userId);
  if (!user || user.balance < 1) {
    for (const ev of events) publishAuctionUpdate(ev);
    return {
      error: "Seu saldo acabou. Compre lances para continuar.",
    } as const;
  }

  user.balance -= 1;
  user.updatedAt = new Date();

  const bidNumber = current.bidCount + 1;
  const now = new Date();
  const deadlineAt = new Date(now.getTime() + auctionDurationMs);

  const list = bidsByAuction.get(current.id) ?? [];
  list.push({
    id: nextBidRowId++,
    auctionId: current.id,
    bidNumber,
    userId,
    bidderName: "Você",
    isAutomated: false,
    source: "user_manual",
    createdAt: now,
  });
  bidsByAuction.set(current.id, list);

  current.startedAt = current.startedAt ?? now;
  current.bidCount = bidNumber;
  current.currentLeaderName = "Você";
  current.currentLeaderUserId = userId;
  current.deadlineAt = deadlineAt;
  current.nextBotAt = systemBidsEnabled
    ? new Date(now.getTime() + 2_500 + Math.random() * 18_500)
    : null;
  current.updatedAt = now;

  events.push(
    createRealtimeUpdate(current, {
      currentAuctionId: current.id,
      status: "live",
      bidCount: bidNumber,
      leader: "Você",
      startedAt: current.startedAt.toISOString(),
      deadlineAt: deadlineAt.toISOString(),
      serverTime: now.toISOString(),
      bid: {
        number: bidNumber,
        leader: "Você",
        createdAt: now.toISOString(),
      },
    }),
  );

  for (const ev of events) publishAuctionUpdate(ev);
  return { state: await memoryReadState(userId) };
}

export async function memoryPurchasePackage(
  userId: string,
  packageId: string,
  requestId?: string,
) {
  await memoryEnsureDemoData();
  const pack = packageSeeds.find((p) => p.id === packageId);
  if (!pack) return { error: "Pacote inválido." } as const;

  const idempotencyKey = requestId ?? randomUUID();
  const existing = purchasesByIdempotency.get(idempotencyKey);
  if (existing) {
    if (existing.userId !== userId || existing.packageId !== packageId) {
      return { error: "Esta solicitação de compra já foi utilizada." } as const;
    }
    return { state: await memoryReadState(userId) };
  }

  const user = users.get(userId);
  if (!user) return { error: "Conta não encontrada." } as const;

  const now = new Date();
  const purchase: MemoryPackagePurchase = {
    id: randomUUID(),
    userId,
    packageId: pack.id,
    baseBids: pack.baseBids,
    bonusBids: pack.bonusBids,
    amountCents: pack.priceCents,
    paymentProvider: "simulated_pix",
    source: "simulated_pix",
    status: "paid",
    idempotencyKey,
    createdAt: now,
    paidAt: now,
  };
  purchases.push(purchase);
  purchasesByIdempotency.set(idempotencyKey, purchase);

  user.balance += pack.baseBids + pack.bonusBids;
  user.updatedAt = now;

  return { state: await memoryReadState(userId) };
}

export async function memoryUpdateProfile(
  userId: string,
  input: { name: string },
) {
  await memoryEnsureDemoData();
  const name = input.name.trim();
  if (name.length < 2) {
    return { error: "Informe um nome com pelo menos 2 caracteres." } as const;
  }
  if (name.length > 120) {
    return { error: "O nome deve ter no máximo 120 caracteres." } as const;
  }

  const user = users.get(userId);
  if (user) {
    user.name = name;
    user.updatedAt = new Date();
  }
  return { state: await memoryReadState(userId) };
}

export async function memoryChangePassword(
  userId: string,
  input: {
    currentPassword: string;
    newPassword: string;
    confirmPassword: string;
  },
) {
  await memoryEnsureDemoData();
  if (!input.currentPassword) return { error: "Informe a senha atual." } as const;
  if (input.newPassword.length < 8) {
    return { error: "A nova senha precisa ter ao menos 8 caracteres." } as const;
  }
  if (input.newPassword.length > 200) {
    return { error: "A nova senha deve ter no máximo 200 caracteres." } as const;
  }
  if (input.newPassword === input.currentPassword) {
    return { error: "A nova senha deve ser diferente da atual." } as const;
  }
  if (input.confirmPassword !== input.newPassword) {
    return { error: "As senhas não coincidem." } as const;
  }

  const user = users.get(userId);
  if (!user?.passwordHash) {
    return { error: "Esta conta não possui uma senha para alterar." } as const;
  }
  if (!(await verifyPassword(input.currentPassword, user.passwordHash))) {
    return { error: "A senha atual está incorreta." } as const;
  }

  user.passwordHash = await hashPassword(input.newPassword);
  user.updatedAt = new Date();
  return { state: await memoryReadState(userId) };
}

export async function memoryRedeemPrize(userId: string, auctionId: number) {
  await memoryEnsureDemoData();
  advanceCurrentAuction();

  const prize = prizes.find(
    (p) => p.auctionId === auctionId && p.userId === userId,
  );
  if (!prize) return { error: "Prêmio não encontrado." } as const;

  if (redemptions.some((r) => r.prizeId === prize.id)) {
    return { error: "Este prêmio já foi resgatado." } as const;
  }

  redemptions.push({
    id: randomUUID(),
    prizeId: prize.id,
    userId,
    status: "requested",
    notes: null,
    requestedAt: new Date(),
    processedAt: null,
  });

  return { state: await memoryReadState(userId) };
}

// Auth & Session helpers
export async function memoryCreateSession(sessionId: string, userId: string) {
  sessions.set(sessionId, { sessionId, userId, lastSeenAt: new Date() });
}

export async function memoryGetSession(sessionId: string) {
  const s = sessions.get(sessionId);
  if (!s) return null;
  s.lastSeenAt = new Date();
  return s;
}

export async function memoryDeleteSession(sessionId: string) {
  sessions.delete(sessionId);
}

export async function memoryGetUserById(userId: string) {
  await memoryEnsureDemoData();
  const user = users.get(userId);
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    isDemo: user.isDemo,
  };
}

export async function memoryRegisterUser(input: {
  name: string;
  email: string;
  passwordHash: string;
  sessionId: string;
}) {
  await memoryEnsureDemoData();
  const normalizedEmail = input.email.trim().toLowerCase();
  if (usersByEmail.has(normalizedEmail)) {
    return { kind: "duplicate" as const };
  }

  const now = new Date();
  const user: MemoryUser = {
    id: randomUUID(),
    name: input.name,
    email: normalizedEmail,
    passwordHash: input.passwordHash,
    isDemo: false,
    balance: 0,
    createdAt: now,
    updatedAt: now,
  };
  users.set(user.id, user);
  usersByEmail.set(normalizedEmail, user.id);
  sessions.set(input.sessionId, {
    sessionId: input.sessionId,
    userId: user.id,
    lastSeenAt: now,
  });

  return {
    kind: "created" as const,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      isDemo: user.isDemo,
    },
  };
}

export async function memoryFindUserForLogin(email: string) {
  await memoryEnsureDemoData();
  const userId = usersByEmail.get(email.trim().toLowerCase());
  if (!userId) return null;
  const user = users.get(userId);
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    isDemo: user.isDemo,
    passwordHash: user.passwordHash,
  };
}

// Admin helpers
function mapAdminAuction(auction: MemoryAuction) {
  return {
    id: auction.id,
    prize: Math.round(auction.prizeAmountCents / 100),
    status: auction.status,
    bidCount: auction.bidCount,
    leader: auction.currentLeaderName,
    startedAt: auction.startedAt?.toISOString() ?? null,
    endedAt: auction.status === "ended" ? auction.updatedAt.toISOString() : null,
  };
}

export async function memoryReadAdminOverview(watcherCount: number) {
  await memoryEnsureDemoData();
  const currentAuction = [...auctions].reverse().find((a) => a.status === "live");
  const previousAuctions = [...auctions]
    .filter((a) => a.status === "ended")
    .reverse()
    .slice(0, 5);
  const upcomingAuctions = auctions
    .filter((a) => a.status === "upcoming")
    .slice(0, 5);

  return {
    currentAuction: currentAuction ? mapAdminAuction(currentAuction) : null,
    watcherCount,
    previousAuctions: previousAuctions.map(mapAdminAuction),
    upcomingAuctions: upcomingAuctions.map(mapAdminAuction),
  };
}

export async function memoryReadAdminAuctionPage(
  status: "ended" | "upcoming",
  cursor: number | undefined,
  limit: number,
) {
  await memoryEnsureDemoData();
  const rows =
    status === "ended"
      ? [...auctions]
          .filter((a) => a.status === "ended" && (cursor === undefined || a.id < cursor))
          .reverse()
      : auctions.filter(
          (a) => a.status === "upcoming" && (cursor === undefined || a.id > cursor),
        );
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  return {
    auctions: page.map(mapAdminAuction),
    nextCursor: hasMore ? (page.at(-1)?.id ?? null) : null,
    hasMore,
  };
}

export async function memoryReadAdminAuctionBids(input: {
  auctionId: number;
  before?: number;
  limit: number;
}) {
  await memoryEnsureDemoData();
  const auction = auctions.find((a) => a.id === input.auctionId);
  if (!auction) return null;

  const rows = [...(bidsByAuction.get(input.auctionId) ?? [])]
    .filter((b) => input.before === undefined || b.bidNumber < input.before)
    .reverse();
  const hasMore = rows.length > input.limit;
  const page = rows.slice(0, input.limit);

  return {
    auction: mapAdminAuction(auction),
    bids: page.map((b) => ({
      id: b.id,
      number: b.bidNumber,
      leader: b.bidderName,
      source: b.source,
      createdAt: b.createdAt.toISOString(),
    })),
    nextBefore: hasMore ? (page.at(-1)?.bidNumber ?? null) : null,
    hasMore,
  };
}

export async function memoryReadAdminCash(input: { offset: number; limit: number }) {
  await memoryEnsureDemoData();
  const inflowCents = purchases
    .filter((p) => p.status === "paid")
    .reduce((sum, p) => sum + p.amountCents, 0);
  const refundCents = purchases
    .filter((p) => p.status === "refunded")
    .reduce((sum, p) => sum + p.amountCents, 0);
  const pendingInflowCents = purchases
    .filter((p) => p.status === "pending")
    .reduce((sum, p) => sum + p.amountCents, 0);

  const prizeOutflowCents = redemptions
    .filter((r) => r.status === "fulfilled")
    .reduce((sum, r) => {
      const prize = prizes.find((p) => p.id === r.prizeId);
      return sum + (prize?.prizeAmountCents ?? 0);
    }, 0);
  const pendingOutflowCents = redemptions
    .filter((r) => r.status === "requested" || r.status === "processing")
    .reduce((sum, r) => {
      const prize = prizes.find((p) => p.id === r.prizeId);
      return sum + (prize?.prizeAmountCents ?? 0);
    }, 0);

  const txRows = [
    ...purchases.map((p) => {
      const pack = packageSeeds.find((seed) => seed.id === p.packageId);
      const user = users.get(p.userId);
      const direction: "inflow" | "outflow" | "pending" | "excluded" =
        p.status === "paid"
          ? "inflow"
          : p.status === "refunded"
            ? "outflow"
            : p.status === "pending"
              ? "pending"
              : "excluded";
      return {
        id: p.id,
        kind: "package_purchase" as const,
        direction,
        status: p.status,
        amountCents: p.amountCents,
        description: `Compra do pacote ${pack?.label || p.packageId}`,
        customerName: user?.name ?? "Cliente",
        source: p.source,
        paymentProvider: p.paymentProvider,
        createdAt: p.createdAt.toISOString(),
        settledAt: p.paidAt?.toISOString() ?? null,
        packageId: p.packageId,
        packageBids: p.baseBids + p.bonusBids,
        auctionId: null,
      };
    }),
    ...redemptions.map((r) => {
      const prize = prizes.find((p) => p.id === r.prizeId);
      const user = users.get(r.userId);
      const direction: "inflow" | "outflow" | "pending" | "excluded" =
        r.status === "fulfilled"
          ? "outflow"
          : r.status === "requested" || r.status === "processing"
            ? "pending"
            : "excluded";
      return {
        id: r.id,
        kind: "prize_redemption" as const,
        direction,
        status: r.status,
        amountCents: prize?.prizeAmountCents ?? 0,
        description: `Resgate do prêmio do leilão #${prize?.auctionId ?? 0}`,
        customerName: user?.name ?? "Cliente",
        source: null,
        paymentProvider: null,
        createdAt: r.requestedAt.toISOString(),
        settledAt: r.processedAt?.toISOString() ?? null,
        packageId: null,
        packageBids: null,
        auctionId: prize?.auctionId ?? null,
      };
    }),
  ].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  const page = txRows.slice(input.offset, input.offset + input.limit);
  const totalCount = txRows.length;
  const hasMore = input.offset + page.length < totalCount;
  const outflowCents = refundCents + prizeOutflowCents;

  return {
    summary: {
      inflowCents,
      refundCents,
      prizeOutflowCents,
      outflowCents,
      netCents: inflowCents - outflowCents,
      pendingInflowCents,
      pendingOutflowCents,
      transactionCount: totalCount,
    },
    transactions: page,
    totalCount,
    nextOffset: hasMore ? input.offset + page.length : null,
    hasMore,
  };
}

export async function memoryReadAdminRedemptions(input: {
  status?: RedemptionStatus;
  search?: string;
  offset: number;
  limit: number;
}) {
  await memoryEnsureDemoData();
  const summary = {
    requested: redemptions.filter((r) => r.status === "requested").length,
    processing: redemptions.filter((r) => r.status === "processing").length,
    fulfilled: redemptions.filter((r) => r.status === "fulfilled").length,
    rejected: redemptions.filter((r) => r.status === "rejected").length,
    totalCount: redemptions.length,
  };

  const search = input.search?.trim().toLowerCase();
  const filtered = redemptions
    .map((r) => {
      const prize = prizes.find((p) => p.id === r.prizeId);
      const user = users.get(r.userId);
      return {
        id: r.id,
        prizeId: r.prizeId,
        auctionId: prize?.auctionId ?? 0,
        amountCents: prize?.prizeAmountCents ?? 0,
        customerName: user?.name ?? "Cliente",
        customerEmail: user?.email ?? "cliente@exemplo.com",
        status: r.status,
        notes: r.notes,
        requestedAt: r.requestedAt.toISOString(),
        processedAt: r.processedAt?.toISOString() ?? null,
      };
    })
    .filter((row) => (!input.status || row.status === input.status))
    .filter(
      (row) =>
        !search ||
        row.id.toLowerCase().includes(search) ||
        row.customerName.toLowerCase().includes(search) ||
        row.customerEmail.toLowerCase().includes(search) ||
        String(row.auctionId).includes(search),
    );

  const page = filtered.slice(input.offset, input.offset + input.limit);
  const nextOffset = input.offset + page.length;
  const hasMore = nextOffset < filtered.length;

  return {
    summary,
    redemptions: page,
    totalCount: filtered.length,
    nextOffset: hasMore ? nextOffset : null,
    hasMore,
  };
}

export async function memoryUpdateAdminRedemption(
  redemptionId: string,
  nextStatus: RedemptionUpdateStatus,
) {
  await memoryEnsureDemoData();
  const current = redemptions.find((r) => r.id === redemptionId);
  if (!current) return { kind: "not_found" as const };

  const allowedTransitions: Record<RedemptionStatus, RedemptionUpdateStatus[]> = {
    requested: ["processing", "rejected"],
    processing: ["fulfilled", "rejected"],
    fulfilled: [],
    rejected: [],
  };
  if (!allowedTransitions[current.status].includes(nextStatus)) {
    return { kind: "conflict" as const };
  }

  current.status = nextStatus;
  current.processedAt = new Date();
  const prize = prizes.find((p) => p.id === current.prizeId);
  const user = users.get(current.userId);

  return {
    kind: "updated" as const,
    redemption: {
      id: current.id,
      prizeId: current.prizeId,
      auctionId: prize?.auctionId ?? 0,
      amountCents: prize?.prizeAmountCents ?? 0,
      customerName: user?.name ?? "Cliente",
      customerEmail: user?.email ?? "cliente@exemplo.com",
      status: current.status,
      notes: current.notes,
      requestedAt: current.requestedAt.toISOString(),
      processedAt: current.processedAt.toISOString(),
    },
  };
}
