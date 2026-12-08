import { memo, type FormEvent, type MutableRefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowLeft, Check, ChevronLeft, ChevronRight, Clock, Eye, EyeOff, Gavel, Loader2, LockKeyhole, LogIn, LogOut, Pencil, Plus, RefreshCw, X, Zap } from 'lucide-react';
import { AnimatePresence, motion, MotionConfig } from 'framer-motion';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import {
  getGetLanceCashAuctionBidsQueryKey,
  getGetAuthMeQueryKey,
  getGetLanceCashAuctionsQueryKey,
  getGetLanceCashStateQueryKey,
  getLanceCashAuctions,
  useGetLanceCashAuctionBids,
  useGetAuthMe,
  useGetLanceCashState,
  useHealthCheck,
  usePostAuthLogin,
  usePostAuthLogout,
  usePostAuthRegister,
  usePlaceLanceCashBid,
  usePurchaseLancePackage,
  useRedeemLanceCashPrize,
  useChangeLanceCashPassword,
  useUpdateLanceCashProfile,
} from '@workspace/api-client-react';
import type {
  AuctionBid,
  LanceCashAuction,
  LanceCashPrize,
  LanceCashState,
  LancePackage,
  PasswordUpdateInput,
  ProfileUpdateInput,
} from '@workspace/api-client-react';
import { useAuctionRealtime, type AuctionRealtimeUpdate } from '@/hooks/use-auction-realtime';
import { Route, Switch, useLocation, Router as WouterRouter } from 'wouter';
import { BidRow, LogoMark, TrophyMark } from '@/design-system';
import './lance-cash.css';

type CountdownConnectionState = 'healthy' | 'delayed' | 'disconnected' | 'sync-error';
type AuctionPageDirection = 'previous' | 'next';

function mergeAuctions(...lists: LanceCashAuction[][]): LanceCashAuction[] {
  const byId = new Map<number, LanceCashAuction>();
  for (const list of lists) {
    for (const auction of list) byId.set(auction.id, auction);
  }
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

const queryClient = new QueryClient();
const BRL0 = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
const BRL2 = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const NUMBER = new Intl.NumberFormat('pt-BR');
const INCOMING_BID_FEEDBACK_MS = 1000;
const INCOMING_BID_FADE_MS = 150;
const AUCTION_PAGE_SIZE = 5;

function apiErrorStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('status' in error)) return undefined;
  return typeof error.status === 'number' ? error.status : undefined;
}

function apiErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'object' && error !== null && 'data' in error) {
    const data = error.data;
    if (typeof data === 'object' && data !== null && 'error' in data && typeof data.error === 'string') {
      return data.error;
    }
  }
  return error instanceof Error ? error.message : fallback;
}

function LoadingView() {
  return (
    <main className="lc-app" aria-label="Carregando disputas" aria-busy="true">
      <header className="lc-header">
        <div className="lc-brand"><LogoMark /> Lance Cash</div>
        <div className="lc-actions">
          <span className="lc-skel lc-skel-header-login" aria-hidden="true" />
        </div>
      </header>

      <nav className="lc-pager" aria-hidden="true">
        <span className="lc-pager-button"><span className="lc-skel lc-skel-pager-control" /></span>
        <div className="lc-pager-caption">
          <span className="lc-skel lc-skel-pager-line" />
        </div>
        <span className="lc-pager-button"><span className="lc-skel lc-skel-pager-control" /></span>
      </nav>

      <div className="lc-slides" aria-hidden="true">
        <section className="lc-slide">
          <div className="lc-slide-inner">
            <h1 className="lc-prize lc-loading-prize">
              <span className="lc-skel lc-skel-prize-value" />
            </h1>

            <section className="lc-loading-current">
              <span className="lc-skel lc-skel-current-ring" />
              <div className="lc-loading-current-copy">
                <span className="lc-skel lc-skel-kicker" />
                <span className="lc-skel lc-skel-leader" />
              </div>
            </section>

            <h2 className="lc-section-title">
              <span className="lc-skel lc-skel-bid-title" />
              <span className="lc-skel lc-skel-bid-count" />
            </h2>

            <ol className="lc-bid-list">
              {Array.from({ length: 5 }, (_, index) => (
                <li className="lc-bid-row" key={index}>
                  <span className="lc-skel lc-skel-avatar" />
                  <span className="lc-skel lc-skel-bid-copy" />
                </li>
              ))}
            </ol>
          </div>
        </section>
      </div>

      <footer className="lc-footer" aria-hidden="true">
        <p><span className="lc-skel lc-skel-footer-copy" /></p>
        <div className="lc-cta lc-skel lc-skel-footer-button" />
      </footer>
    </main>
  );
}

const AuctionCountdown = memo(function AuctionCountdown({
  auctionId,
  status,
  deadlineAt,
  serverOffsetRef,
  isVerifying,
  isSyncUnconfirmed,
  connectionState,
  onDeadline,
}: {
  auctionId: number;
  status: 'live' | 'ended' | 'upcoming';
  deadlineAt: string | null;
  serverOffsetRef: MutableRefObject<number>;
  isVerifying: boolean;
  isSyncUnconfirmed: boolean;
  connectionState: CountdownConnectionState;
  onDeadline: (auctionId: number, deadlineAt: string) => void;
}) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (status !== 'live' || !deadlineAt) return;

    setNow(Date.now());
    if (isSyncUnconfirmed) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [deadlineAt, isSyncUnconfirmed, status]);

  const remainingMs = status === 'live' && deadlineAt
    ? Math.max(0, Date.parse(deadlineAt) - (now + serverOffsetRef.current))
    : 0;
  const seconds = Math.ceil(remainingMs / 1000);
  const ringProgress = status === 'live' ? Math.min(100, (remainingMs / 15_000) * 100) : 0;
  const deadlineReached = status === 'live' && Boolean(deadlineAt) && remainingMs === 0;
  const showVerification = status === 'live' && Boolean(deadlineAt) && (isVerifying || deadlineReached);
  const isOpen = status === 'live' && !deadlineAt;
  const hasActiveTimer = status === 'live' && Boolean(deadlineAt) && !showVerification;
  const isLow = hasActiveTimer && seconds < 5 && connectionState === 'healthy';
  const connectionClass = status === 'live' && connectionState !== 'healthy' ? ` is-${connectionState}` : '';

  const ringState = status === 'ended'
    ? 'ended'
    : status === 'upcoming'
      ? 'upcoming'
      : isOpen
        ? 'open'
        : showVerification
          ? 'verifying'
          : 'timer';
  const ringDashOffset = ringState === 'verifying' || ringState === 'ended'
    ? 100
    : hasActiveTimer
      ? 100 - ringProgress
      : 0;

  useEffect(() => {
    if (deadlineReached && deadlineAt) onDeadline(auctionId, deadlineAt);
  }, [auctionId, deadlineAt, deadlineReached, onDeadline]);

  return (
    <div className={`lc-ring is-${ringState}${ringState !== 'timer' ? ' is-badge' : ''}${isLow ? ' is-low' : ''}${connectionClass}`}>
      <svg
        className={`lc-ring-progress${hasActiveTimer ? ' is-visible' : ''}`}
        viewBox="0 0 40 40"
        aria-hidden="true"
      >
        <circle className="ring-bg" cx="20" cy="20" r="17" />
        <circle
          className="ring-fill"
          cx="20"
          cy="20"
          r="17"
          pathLength="100"
          style={{ strokeDashoffset: ringDashOffset }}
        />
      </svg>
      <AnimatePresence initial={false} mode="wait">
        {ringState === 'ended' && (
          <motion.span
            key="ended"
            className="lc-ring-icon"
            role="img"
            aria-label="Disputa encerrada"
            initial={{ opacity: 0, scale: 0.72 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.72 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          >
            <Check size={22} strokeWidth={3} aria-hidden="true" />
          </motion.span>
        )}
        {ringState === 'upcoming' && (
          <motion.span
            key="upcoming"
            className="lc-ring-icon"
            role="img"
            aria-label="Disputa agendada"
            initial={{ opacity: 0, scale: 0.72 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.72 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          >
            <Clock size={22} strokeWidth={2.2} aria-hidden="true" />
          </motion.span>
        )}
        {ringState === 'open' && (
          <motion.span
            key="open"
            className="lc-ring-icon"
            role="status"
            aria-label="Disputa aberta, aguardando o primeiro lance"
            initial={{ opacity: 0, scale: 0.72 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.72 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          >
            <Gavel size={24} strokeWidth={2.2} aria-hidden="true" />
          </motion.span>
        )}
        {ringState === 'verifying' && (
          <motion.span
            key="verifying"
            className="lc-ring-icon"
            role="status"
            aria-label="Verificando o resultado com o servidor"
            initial={{ opacity: 0, scale: 0.72 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.72 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          >
            <Loader2 className="lc-sync-spinner" size={24} strokeWidth={2.5} aria-hidden="true" />
          </motion.span>
        )}
        {ringState === 'timer' && (
          <motion.b
            key="timer"
            role="timer"
            aria-label={`${seconds} segundos restantes`}
            initial={{ opacity: 0, scale: 0.78 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.78 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          >
            {seconds}
          </motion.b>
        )}
      </AnimatePresence>
    </div>
  );
});

function LanceCash() {
  const queryClient = useQueryClient();
  const authQuery = useGetAuthMe({
    query: {
      retry: false,
      refetchInterval: false,
      refetchOnWindowFocus: false,
      refetchOnMount: false,
    },
  });
  const isAuthenticated = Boolean(authQuery.data?.user) && apiErrorStatus(authQuery.error) !== 401;
  const authenticatedUser = isAuthenticated ? authQuery.data?.user : undefined;
  const authenticatedUserEmail = authenticatedUser?.email.toLowerCase();
  const auctionScope = isAuthenticated && authenticatedUser ? authenticatedUser.id : 'public';
  const serverOffsetRef = useRef(0);
  const accountStateRefreshRef = useRef(false);
  const refreshStateAfterAccountRef = useRef(false);
  const handleAuctionUpdate = useCallback((event: AuctionRealtimeUpdate) => {
    serverOffsetRef.current = Date.parse(event.serverTime) - Date.now();

    let shouldRefreshState = false;
    const queryKey = getGetLanceCashStateQueryKey();
    if (!accountStateRefreshRef.current) {
      void queryClient.cancelQueries({ queryKey, exact: true });
    }
    queryClient.setQueryData<LanceCashState>(queryKey, (current) => {
      if (!current) {
        shouldRefreshState = true;
        return current;
      }

      if (
        authenticatedUserEmail &&
        !accountStateRefreshRef.current &&
        current.user?.email.toLowerCase() !== authenticatedUserEmail
      ) {
        shouldRefreshState = true;
      }

      const existing = current.auctions.find((auction) => auction.id === event.auctionId);
      if (existing && event.bidCount < existing.bidCount) return current;
      if (existing && event.bidCount > existing.bidCount + 1) shouldRefreshState = true;
      if (!existing && event.status !== 'upcoming') {
        shouldRefreshState = true;
        return current;
      }

      const publicLeader = !isAuthenticated && event.leader === 'Você'
        ? 'Participante'
        : event.leader;
      const incomingBid = event.bid
        ? {
          ...event.bid,
          leader: !isAuthenticated && event.bid.leader === 'Você'
            ? 'Participante'
            : event.bid.leader,
        }
        : null;
      const bids = incomingBid
        ? [
          incomingBid,
          ...(existing?.bids ?? []).filter((bid) => bid.number !== incomingBid.number),
        ].sort((a, b) => b.number - a.number).slice(0, 12)
        : existing?.bids ?? [];
      const updatedAuction: LanceCashAuction = {
        id: event.auctionId,
        prize: event.prize,
        status: event.status,
        bidCount: event.bidCount,
        leader: publicLeader,
        startedAt: event.startedAt,
        deadlineAt: event.deadlineAt,
        usedBids: existing?.usedBids ?? 0,
        bids,
        historyHasMore: event.bidCount > bids.length,
      };
      const auctions = existing
        ? current.auctions.map((auction) => auction.id === event.auctionId ? updatedAuction : auction)
        : [...current.auctions, updatedAuction].sort((a, b) => a.id - b.id);

      return {
        ...current,
        currentAuctionId: event.currentAuctionId,
        auctions,
      };
    });

    if (shouldRefreshState) {
      if (accountStateRefreshRef.current) {
        refreshStateAfterAccountRef.current = true;
      } else {
        void queryClient.invalidateQueries({ queryKey });
      }
    }
  }, [authenticatedUserEmail, isAuthenticated, queryClient]);
  const realtimeConnected = useAuctionRealtime(handleAuctionUpdate);
  const [browserOnline, setBrowserOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const updateOnlineStatus = () => setBrowserOnline(navigator.onLine);
    window.addEventListener('online', updateOnlineStatus);
    window.addEventListener('offline', updateOnlineStatus);
    return () => {
      window.removeEventListener('online', updateOnlineStatus);
      window.removeEventListener('offline', updateOnlineStatus);
    };
  }, []);
  const [verificationTarget, setVerificationTarget] = useState<{
    auctionId: number;
    deadlineAt: string;
  } | null>(null);
  const verificationTargetRef = useRef<typeof verificationTarget>(null);
  const requestDeadlineVerification = useCallback((auctionId: number, deadlineAt: string) => {
    const current = verificationTargetRef.current;
    if (current?.auctionId === auctionId && current.deadlineAt === deadlineAt) return;

    const target = { auctionId, deadlineAt };
    verificationTargetRef.current = target;
    setVerificationTarget(target);
    if (accountStateRefreshRef.current) {
      refreshStateAfterAccountRef.current = true;
    } else {
      void queryClient.invalidateQueries({ queryKey: getGetLanceCashStateQueryKey() });
    }
  }, [queryClient]);
  const stateQuery = useGetLanceCashState({
    query: {
      refetchInterval: false,
      refetchOnWindowFocus: false,
      refetchOnMount: false,
    },
  });
  const hasStateSyncError = stateQuery.isError && Boolean(stateQuery.data);
  const serverConnectionLost = !browserOnline || !realtimeConnected && hasStateSyncError;
  const stateSyncFailed = browserOnline && realtimeConnected && hasStateSyncError;
  const isStateUnverified = serverConnectionLost || stateSyncFailed;
  const countdownConnectionState: CountdownConnectionState = serverConnectionLost ? 'disconnected'
    : stateSyncFailed ? 'sync-error'
      : realtimeConnected ? 'healthy' : 'delayed';
  useHealthCheck();
  const state = stateQuery.data as LanceCashState | undefined;
  const [loadedAuctionState, setLoadedAuctionState] = useState<{ scope: string; auctions: LanceCashAuction[] }>({ scope: 'public', auctions: [] });
  const [auctionPageAvailability, setAuctionPageAvailability] = useState<{ scope: string; previous: boolean; next: boolean }>({ scope: '', previous: false, next: false });
  const [loadingAuctionPages, setLoadingAuctionPages] = useState<{ scope: string; previous: boolean; next: boolean }>({ scope: 'public', previous: false, next: false });
  const hasAccountData =
    authenticatedUser !== undefined &&
    state !== undefined &&
    state.user !== null &&
    state.user.name.trim().length > 0 &&
    state.user.email.trim().length > 0 &&
    state.user.email.toLowerCase() === authenticatedUser.email.toLowerCase() &&
    Number.isFinite(state.balance);
  const loadedAuctions = loadedAuctionState.scope === auctionScope
    ? loadedAuctionState.auctions
    : [];
  const loadedFirstAuctionId = loadedAuctions[0]?.id;
  const loadedLastAuctionId = loadedAuctions.at(-1)?.id;
  const auctions = mergeAuctions(loadedAuctions, state?.auctions ?? []);
  const hasMorePreviousAuctions = auctionPageAvailability.scope === auctionScope
    ? auctionPageAvailability.previous
    : state?.auctionPagination?.hasPrevious ?? false;
  const hasMoreNextAuctions = auctionPageAvailability.scope === auctionScope
    ? auctionPageAvailability.next
    : state?.auctionPagination?.hasNext ?? false;
  const currentIndex = Math.max(0, auctions.findIndex((auction) => auction.id === state?.currentAuctionId));
  const currentAuction = auctions[currentIndex];
  const [isCurrentAuctionLow, setIsCurrentAuctionLow] = useState(false);
  const currentAuctionDeadlineAt = currentAuction?.status === 'live' ? currentAuction.deadlineAt : null;
  useEffect(() => {
    if (!currentAuctionDeadlineAt || isStateUnverified) {
      setIsCurrentAuctionLow(false);
      return;
    }
    const check = () => {
      const remaining = Date.parse(currentAuctionDeadlineAt) - (Date.now() + serverOffsetRef.current);
      const isLowNow = remaining > 0 && remaining < 5_000;
      setIsCurrentAuctionLow(isLowNow);
      return remaining;
    };
    const remaining = check();
    if (remaining <= 0 || remaining < 5_000) return;
    const timer = window.setTimeout(check, remaining - 4_950);
    return () => window.clearTimeout(timer);
  }, [currentAuctionDeadlineAt, isStateUnverified]);
  useEffect(() => {
    if (!verificationTarget || !state) return;
    const checkedAuction = state.auctions.find((auction) => auction.id === verificationTarget.auctionId);
    if (
      !checkedAuction ||
      checkedAuction.status !== 'live' ||
      checkedAuction.deadlineAt !== verificationTarget.deadlineAt
    ) {
      verificationTargetRef.current = null;
      setVerificationTarget(null);
    }
  }, [state, verificationTarget]);
  const [visibleIndex, setVisibleIndex] = useState(0);
  const [historyRequest, setHistoryRequest] = useState<{ auctionId: number; before: number } | null>(null);
  const [historyExtra, setHistoryExtra] = useState<Record<number, AuctionBid[]>>({});
  const [historyHasMoreByAuction, setHistoryHasMoreByAuction] = useState<Record<number, boolean>>({});
  const [selectedPackageId, setSelectedPackageId] = useState('popular');
  const [toastText, setToastText] = useState('');
  const [incomingBid, setIncomingBid] = useState<{ auctionId: number; bidNumber: number } | null>(null);
  const [accountView, setAccountView] = useState<'main' | 'prizes' | 'profile' | 'password'>('main');
  const [accountNotice, setAccountNotice] = useState('');
  const [authMode, setAuthMode] = useState<'in' | 'up' | 'forgot'>('in');
  const [authName, setAuthName] = useState('');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authErrors, setAuthErrors] = useState<Record<string, string>>({});
  const [authNotice, setAuthNotice] = useState('');
  const [authShowPassword, setAuthShowPassword] = useState(false);
  const [profileName, setProfileName] = useState('');
  const [passwordCurrent, setPasswordCurrent] = useState('');
  const [passwordNew, setPasswordNew] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [profileErrors, setProfileErrors] = useState<Record<string, string>>({});
  const [redeemingId, setRedeemingId] = useState<number | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [toastTimer, setToastTimer] = useState<number | null>(null);
  const [offsetScroll, setOffsetScroll] = useState<number | null>(null);
  const slidesRef = useRef<HTMLDivElement>(null);
  const bidListRefs = useRef(new Map<number, HTMLOListElement>());
  const historySentinelRefs = useRef(new Map<number, HTMLLIElement>());
  const purchaseDialogRef = useRef<HTMLDialogElement>(null);
  const accountDialogRef = useRef<HTMLDialogElement>(null);
  const authDialogRef = useRef<HTMLDialogElement>(null);
  const scrollFrame = useRef<number | null>(null);
  const initializedAuctionRef = useRef<number | null>(null);
  const packageRequestRef = useRef<{ packageId: string; requestId: string } | null>(null);
  const lastBidCountByAuctionRef = useRef<Map<number, number> | null>(null);
  const incomingBidTimerRef = useRef<number | null>(null);
  const auctionPageLoadingRef = useRef(new Set<string>());
  const failedAuctionPageRequestsRef = useRef(new Set<string>());
  const pendingAuctionAnchorRef = useRef<{ auctionId: number; left: number } | null>(null);
  const auctionNavigationRef = useRef<AuctionPageDirection | null>(null);
  const auctionScrollTargetRef = useRef<{ auctionId: number; behavior: ScrollBehavior } | null>(null);
  const carouselInitializedRef = useRef(false);
  const hasConnectedRealtimeRef = useRef(false);

  const visibleAuction = auctions[visibleIndex] ?? currentAuction;
  const historyParams = {
    auctionId: historyRequest?.auctionId ?? visibleAuction?.id ?? state?.currentAuctionId ?? 1,
    before: historyRequest?.before ?? 1,
  };
  const historyQuery = useGetLanceCashAuctionBids(historyParams, {
    query: {
      queryKey: getGetLanceCashAuctionBidsQueryKey(historyParams),
      enabled: historyRequest !== null,
    },
  });
  const historyBusy = historyRequest !== null && historyQuery.isFetching;
  const requestOlderBids = useCallback((auction: LanceCashAuction) => {
    if (auction.status === 'upcoming' || historyRequest !== null || historyQuery.isFetching) return;

    const loaded = [
      ...(historyExtra[auction.id] ?? []),
      ...auction.bids,
    ];
    const oldest = loaded.length
      ? Math.min(...loaded.map((bid) => bid.number))
      : 1;
    const hasMore = historyHasMoreByAuction[auction.id] ?? auction.historyHasMore;
    if (hasMore && oldest > 1) {
      setHistoryRequest({ auctionId: auction.id, before: oldest });
    }
  }, [historyExtra, historyHasMoreByAuction, historyQuery.isFetching, historyRequest]);
  const bidMutation = usePlaceLanceCashBid();
  const packageMutation = usePurchaseLancePackage();
  const profileMutation = useUpdateLanceCashProfile();
  const passwordMutation = useChangeLanceCashPassword();
  const redeemMutation = useRedeemLanceCashPrize();
  const loginMutation = usePostAuthLogin();
  const registerMutation = usePostAuthRegister();
  const logoutMutation = usePostAuthLogout();

  useEffect(() => {
    if (!realtimeConnected) return;
    if (!hasConnectedRealtimeRef.current) {
      hasConnectedRealtimeRef.current = true;
      return;
    }
    if (accountStateRefreshRef.current) {
      refreshStateAfterAccountRef.current = true;
      return;
    }
    const queryKey = getGetLanceCashStateQueryKey();
    void queryClient.invalidateQueries({ queryKey });
  }, [queryClient, realtimeConnected]);

  useEffect(() => {
    if (state?.serverTime) serverOffsetRef.current = Date.parse(state.serverTime) - Date.now();
  }, [state?.serverTime]);

  useEffect(() => {
    if (!state) return;
    const stateFirstId = state.auctions[0]?.id;
    const stateLastId = state.auctions.at(-1)?.id;
    setAuctionPageAvailability((current) => {
      const keepPrevious = current.scope === auctionScope &&
        stateFirstId !== undefined &&
        loadedFirstAuctionId !== undefined &&
        loadedFirstAuctionId < stateFirstId;
      const keepNext = current.scope === auctionScope &&
        stateLastId !== undefined &&
        loadedLastAuctionId !== undefined &&
        loadedLastAuctionId > stateLastId;
      const next = {
        scope: auctionScope,
        previous: keepPrevious ? current.previous : state.auctionPagination?.hasPrevious ?? false,
        next: keepNext ? current.next : state.auctionPagination?.hasNext ?? false,
      };
      return current.scope === next.scope &&
        current.previous === next.previous &&
        current.next === next.next
        ? current
        : next;
    });
  }, [state, auctionScope, loadedFirstAuctionId, loadedLastAuctionId]);

  useLayoutEffect(() => {
    if (!state) return;

    const previousCounts = lastBidCountByAuctionRef.current;
    const activeAuction = state.auctions.find(
      (auction) => auction.id === state.currentAuctionId && auction.status === 'live',
    );
    const previousCount = activeAuction ? previousCounts?.get(activeAuction.id) : undefined;

    if (activeAuction && previousCount !== undefined && activeAuction.bidCount > previousCount) {
      setIncomingBid({ auctionId: activeAuction.id, bidNumber: activeAuction.bidCount });
      if (incomingBidTimerRef.current !== null) window.clearTimeout(incomingBidTimerRef.current);
      incomingBidTimerRef.current = window.setTimeout(() => {
        setIncomingBid(null);
        incomingBidTimerRef.current = null;
      }, INCOMING_BID_FEEDBACK_MS - INCOMING_BID_FADE_MS);
    }

    lastBidCountByAuctionRef.current = new Map(
      state.auctions.map((auction) => [
        auction.id,
        Math.max(previousCounts?.get(auction.id) ?? auction.bidCount, auction.bidCount),
      ]),
    );
  }, [state?.auctions, state?.currentAuctionId]);

  useEffect(() => () => {
    if (toastTimer) window.clearTimeout(toastTimer);
    if (scrollFrame.current !== null) window.cancelAnimationFrame(scrollFrame.current);
  }, [toastTimer]);

  useEffect(() => () => {
    if (incomingBidTimerRef.current !== null) window.clearTimeout(incomingBidTimerRef.current);
  }, []);

  useEffect(() => {
    if (!accountNotice) return;
    const timer = window.setTimeout(() => setAccountNotice(''), 4000);
    return () => window.clearTimeout(timer);
  }, [accountNotice]);

  useEffect(() => {
    if (apiErrorStatus(authQuery.error) !== 401) return;
    accountDialogRef.current?.close();
    queryClient.removeQueries({ queryKey: ['/api/lance-cash/bids/history'] });
    if (accountStateRefreshRef.current) {
      refreshStateAfterAccountRef.current = true;
    } else {
      void queryClient.invalidateQueries({ queryKey: getGetLanceCashStateQueryKey() });
    }
  }, [authQuery.error, queryClient]);

  useEffect(() => {
    setHistoryExtra({});
    setHistoryHasMoreByAuction({});
    setHistoryRequest(null);
    setLoadedAuctionState({ scope: auctionScope, auctions: [] });
    setAuctionPageAvailability({
      scope: auctionScope,
      previous: state?.auctionPagination?.hasPrevious ?? false,
      next: state?.auctionPagination?.hasNext ?? false,
    });
    setLoadingAuctionPages({ scope: auctionScope, previous: false, next: false });
    auctionPageLoadingRef.current.clear();
    failedAuctionPageRequestsRef.current.clear();
    pendingAuctionAnchorRef.current = null;
    auctionNavigationRef.current = null;
    auctionScrollTargetRef.current = null;
    queryClient.removeQueries({ queryKey: ['/api/lance-cash/bids/history'] });
    queryClient.removeQueries({ queryKey: ['/api/lance-cash/auctions'] });
  }, [auctionScope, queryClient]);

  useEffect(() => {
    auctionNavigationRef.current = null;
    pendingAuctionAnchorRef.current = null;
  }, [auctionScope]);

  useEffect(() => {
    if (!visibleAuction || visibleAuction.status === 'upcoming' || typeof IntersectionObserver === 'undefined') return;
    const sentinel = historySentinelRefs.current.get(visibleAuction.id);
    if (!sentinel) return;

    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        requestOlderBids(visibleAuction);
      }
    }, { root: null, rootMargin: '160px 0px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    visibleAuction?.id,
    visibleAuction?.status,
    visibleAuction?.bidCount,
    visibleAuction?.bids,
    visibleAuction?.historyHasMore,
    requestOlderBids,
  ]);

  useEffect(() => {
    if (!state) return;
    const previousId = initializedAuctionRef.current;
    if (previousId === null) {
      initializedAuctionRef.current = state.currentAuctionId;
      setVisibleIndex(currentIndex);
      setOffsetScroll(currentIndex);
      return;
    }
    if (previousId !== state.currentAuctionId) {
      const previousIndex = auctions.findIndex((auction) => auction.id === previousId);
      initializedAuctionRef.current = state.currentAuctionId;
      if (previousIndex >= 0) {
        const isCurrentVisible = slidesRef.current
          ? Math.round(slidesRef.current.scrollLeft / slidesRef.current.clientWidth) === previousIndex
          : visibleIndex === previousIndex;

        if (isCurrentVisible) {
          const timer = window.setTimeout(() => {
            auctionScrollTargetRef.current = { auctionId: state.currentAuctionId, behavior: 'smooth' };
            const element = slidesRef.current;
            if (element) {
              const newTargetIndex = auctions.findIndex((auction) => auction.id === state.currentAuctionId);
              if (newTargetIndex >= 0) {
                auctionScrollTargetRef.current = null;
                pendingAuctionAnchorRef.current = null;
                element.scrollTo({
                  left: newTargetIndex * element.clientWidth,
                  behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
                });
                setVisibleIndex(newTargetIndex);
              }
            }
          }, 1100);
        } else {
          setVisibleIndex(currentIndex);
        }
      }
    }
  }, [state?.currentAuctionId, currentIndex, visibleIndex, auctions]);

  useLayoutEffect(() => {
    if (offsetScroll !== null && slidesRef.current) {
      slidesRef.current.scrollLeft = offsetScroll * slidesRef.current.clientWidth;
      carouselInitializedRef.current = true;
      setOffsetScroll(null);
    }
  }, [offsetScroll]);

  useLayoutEffect(() => {
    const element = slidesRef.current;
    if (!element || !auctions.length) return;

    const target = auctionScrollTargetRef.current;
    if (target) {
      const targetIndex = auctions.findIndex((auction) => auction.id === target.auctionId);
      if (targetIndex >= 0) {
        auctionScrollTargetRef.current = null;
        pendingAuctionAnchorRef.current = null;
        element.scrollTo({
          left: targetIndex * element.clientWidth,
          behavior: target.behavior,
        });
        setVisibleIndex(targetIndex);
        return;
      }
    }

    const anchor = pendingAuctionAnchorRef.current;
    if (anchor) {
      pendingAuctionAnchorRef.current = null;
      const anchorElement = element.querySelector<HTMLElement>(
        `[data-testid="section-auction-${anchor.auctionId}"]`,
      );
      if (anchorElement) {
        const horizontalShift = anchorElement.getBoundingClientRect().left - anchor.left;
        if (Math.abs(horizontalShift) > 0.5) element.scrollLeft += horizontalShift;
        const visible = Math.max(
          0,
          Math.min(auctions.length - 1, Math.round(element.scrollLeft / element.clientWidth)),
        );
        setVisibleIndex(visible);
      }
    }
  }, [auctions]);

  useEffect(() => {
    if (historyRequest === null || !historyQuery.data) return;
    const received = historyQuery.data.bids ?? [];
    setHistoryHasMoreByAuction((existing) => ({
      ...existing,
      [historyRequest.auctionId]: historyQuery.data.hasMore,
    }));
    setHistoryExtra((existing) => {
      const already = new Set(existing[historyRequest.auctionId]?.map((bid) => bid.number) ?? []);
      const unique = received.filter((bid) => !already.has(bid.number));
      return { ...existing, [historyRequest.auctionId]: [...(existing[historyRequest.auctionId] ?? []), ...unique] };
    });
    setHistoryRequest(null);
  }, [historyQuery.data, historyRequest]);

  useLayoutEffect(() => {
    if (!incomingBid || visibleAuction?.id !== incomingBid.auctionId) return;
    const element = bidListRefs.current.get(incomingBid.auctionId);
    if (!element) return;
    const newRow = element.querySelector<HTMLElement>(`[data-bid-number="${incomingBid.bidNumber}"]`);
    if (!newRow) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const rowShift = newRow.offsetHeight;
    if (rowShift <= 0) return;
    const rows = Array.from(element.querySelectorAll<HTMLElement>('.lc-bid-row'));
    rows.forEach((row) => {
      row.style.transition = 'none';
      row.style.transform = `translateY(-${rowShift}px)`;
    });
    if (!reducedMotion) newRow.style.opacity = '0';
    void element.offsetHeight;

    const transition = reducedMotion
      ? 'none'
      : 'transform .45s cubic-bezier(.2, .8, .2, 1), opacity .45s ease';
    rows.forEach((row) => {
      row.style.transition = transition;
      row.style.transform = 'translateY(0)';
    });
    if (!reducedMotion) newRow.style.opacity = '1';
  }, [incomingBid, visibleAuction?.id]);

  const patchState = (next: LanceCashState) => {
    queryClient.setQueryData(getGetLanceCashStateQueryKey(), next);
  };

  const showToast = (message: string) => {
    setToastText(message);
    if (toastTimer) window.clearTimeout(toastTimer);
    setToastTimer(window.setTimeout(() => setToastText(''), 2400));
  };

  const loadAuctionPage = useCallback(async (direction: AuctionPageDirection) => {
    if (!state || !auctions.length) return;
    if (direction === 'previous' && !hasMorePreviousAuctions) return;
    if (direction === 'next' && !hasMoreNextAuctions) return;

    const cursor = direction === 'previous' ? auctions[0].id : auctions[auctions.length - 1].id;
    const requestKey = `${auctionScope}:${direction}:${cursor}`;
    if (auctionPageLoadingRef.current.has(requestKey) || failedAuctionPageRequestsRef.current.has(requestKey)) return;

    const params = { direction, cursor, limit: AUCTION_PAGE_SIZE } as const;
    auctionPageLoadingRef.current.add(requestKey);
    setLoadingAuctionPages((current) => ({
      scope: auctionScope,
      previous: (current.scope === auctionScope && current.previous) || direction === 'previous',
      next: (current.scope === auctionScope && current.next) || direction === 'next',
    }));

    try {
      const page = await queryClient.fetchQuery({
        queryKey: [...getGetLanceCashAuctionsQueryKey(params), auctionScope],
        queryFn: () => getLanceCashAuctions(params),
        staleTime: 30_000,
      });
      const addedAuctions = page.auctions.filter(
        (auction) => !auctions.some((loaded) => loaded.id === auction.id),
      );

      if (
        direction === 'previous' &&
        addedAuctions.length > 0 &&
        auctionNavigationRef.current !== direction
      ) {
        const element = slidesRef.current;
        if (element && element.clientWidth > 0) {
          const index = Math.max(
            0,
            Math.min(auctions.length - 1, Math.round(element.scrollLeft / element.clientWidth)),
          );
          const slide = element.children.item(index) as HTMLElement | null;
          const auctionId = Number(
            slide?.getAttribute('data-testid')?.replace('section-auction-', ''),
          );
          if (Number.isInteger(auctionId)) {
            pendingAuctionAnchorRef.current = {
              auctionId,
              left: slide?.getBoundingClientRect().left ?? 0,
            };
          }
        }
      }
      if (auctionNavigationRef.current === direction) {
        const target = direction === 'previous'
          ? page.auctions.at(-1)
          : page.auctions[0];
        if (target) auctionScrollTargetRef.current = { auctionId: target.id, behavior: 'smooth' };
        auctionNavigationRef.current = null;
      }

      setLoadedAuctionState((current) => ({
        scope: auctionScope,
        auctions: mergeAuctions(
          current.scope === auctionScope ? current.auctions : [],
          page.auctions,
        ),
      }));
      setAuctionPageAvailability((current) => ({
        scope: auctionScope,
        previous: direction === 'previous'
          ? page.hasMore
          : current.scope === auctionScope
            ? current.previous
            : state.auctionPagination?.hasPrevious ?? false,
        next: direction === 'next'
          ? page.hasMore
          : current.scope === auctionScope
            ? current.next
            : state.auctionPagination?.hasNext ?? false,
      }));
      failedAuctionPageRequestsRef.current.delete(requestKey);
    } catch {
      failedAuctionPageRequestsRef.current.add(requestKey);
      if (auctionNavigationRef.current === direction) auctionNavigationRef.current = null;
      showToast('Não foi possível carregar mais disputas. Tente novamente.');
    } finally {
      auctionPageLoadingRef.current.delete(requestKey);
      setLoadingAuctionPages((current) => current.scope !== auctionScope
        ? current
        : {
            ...current,
            [direction]: false,
          });
    }
  }, [
    auctionScope,
    auctions,
    hasMoreNextAuctions,
    hasMorePreviousAuctions,
    queryClient,
    showToast,
    state,
  ]);

  useEffect(() => {
    if (
      !state ||
      !carouselInitializedRef.current ||
      !auctions.length ||
      loadingAuctionPages.scope === auctionScope &&
        (loadingAuctionPages.previous || loadingAuctionPages.next)
    ) return;

    const element = slidesRef.current;
    const activeIndex = element?.clientWidth
      ? Math.round(element.scrollLeft / element.clientWidth)
      : visibleIndex;
    if (activeIndex <= 1 && activeIndex < currentIndex && hasMorePreviousAuctions) {
      void loadAuctionPage('previous');
    } else if (activeIndex >= auctions.length - 2 && activeIndex > currentIndex && hasMoreNextAuctions) {
      void loadAuctionPage('next');
    }
  }, [
    auctionScope,
    auctions.length,
    currentIndex,
    hasMoreNextAuctions,
    hasMorePreviousAuctions,
    loadAuctionPage,
    loadingAuctionPages,
    state,
    visibleIndex,
  ]);

  const scrollToIndex = (index: number) => {
    const element = slidesRef.current;
    if (!element) return;
    const clamped = Math.max(0, Math.min(auctions.length - 1, index));
    element.scrollTo({ left: clamped * element.clientWidth, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };

  const navigateAuctionPage = (direction: AuctionPageDirection) => {
    const atBoundary = direction === 'previous'
      ? visibleIndex === 0
      : visibleIndex >= auctions.length - 1;
    if (!atBoundary) {
      scrollToIndex(visibleIndex + (direction === 'previous' ? -1 : 1));
      return;
    }

    const hasMore = direction === 'previous' ? hasMorePreviousAuctions : hasMoreNextAuctions;
    const cursor = direction === 'previous' ? auctions[0]?.id : auctions.at(-1)?.id;
    if (!hasMore || cursor === undefined) return;

    failedAuctionPageRequestsRef.current.delete(`${auctionScope}:${direction}:${cursor}`);
    auctionNavigationRef.current = direction;
    void loadAuctionPage(direction);
  };

  const syncVisible = () => {
    if (!slidesRef.current || !auctions.length) return;
    const nextIndex = Math.max(0, Math.min(auctions.length - 1, Math.round(slidesRef.current.scrollLeft / slidesRef.current.clientWidth)));
    setVisibleIndex((old) => old === nextIndex ? old : nextIndex);
  };

  const openPurchase = () => {
    if (!isAuthenticated) {
      openAuth();
      return;
    }
    if (!hasAccountData) return;
    if (!purchaseDialogRef.current?.open) purchaseDialogRef.current?.showModal();
  };
  const openAccount = () => {
    if (!isAuthenticated) {
      openAuth();
      return;
    }
    if (!hasAccountData) return;
    setAccountView('main');
    setAccountNotice('');
    accountDialogRef.current?.showModal();
  };
  const openAuth = () => {
    setAuthMode('in');
    setAuthName('');
    setAuthEmail('');
    setAuthPassword('');
    setAuthErrors({});
    setAuthNotice('');
    setAuthShowPassword(false);
    const showAuth = () => {
      if (!authDialogRef.current?.open) authDialogRef.current?.showModal();
    };
    if (accountDialogRef.current?.open) {
      accountDialogRef.current.close();
      window.requestAnimationFrame(showAuth);
    } else {
      showAuth();
    }
  };
  const changeAuthMode = (mode: 'in' | 'up' | 'forgot') => {
    setAuthMode(mode);
    setAuthErrors({});
    setAuthNotice('');
    setAuthPassword('');
  };
  const submitForgot = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const email = authEmail.trim();
    const errors: Record<string, string> = {};
    if (!email) errors.email = 'Informe seu e-mail.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) errors.email = 'Digite um e-mail válido.';
    setAuthErrors(errors);
    setAuthNotice('');
    if (Object.keys(errors).length) return;
    setAuthNotice('Se este e-mail estiver cadastrado, enviamos as instruções de recuperação de senha para sua caixa de entrada.');
  };
  const submitAuth = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const email = authEmail.trim();
    const errors: Record<string, string> = {};
    if (authMode === 'up' && authName.trim().length < 2) errors.name = 'Informe seu nome.';
    if (!email) errors.email = 'Informe seu e-mail.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) errors.email = 'Digite um e-mail válido.';
    if (!authPassword) errors.password = 'Informe sua senha.';
    else if (authMode === 'up' && authPassword.length < 8) errors.password = 'Use pelo menos 8 caracteres.';
    else if (authPassword.length > 200) errors.password = 'Use uma senha com até 200 caracteres.';
    setAuthErrors(errors);
    setAuthNotice('');
    if (Object.keys(errors).length) return;
    try {
      const result = authMode === 'up'
        ? await registerMutation.mutateAsync({
          data: { name: authName.trim(), email, password: authPassword },
        })
        : await loginMutation.mutateAsync({
          data: { email, password: authPassword },
        });
      await queryClient.cancelQueries({ queryKey: getGetAuthMeQueryKey(), exact: true });
      queryClient.setQueryData(getGetAuthMeQueryKey(), result);
      queryClient.removeQueries({ queryKey: ['/api/lance-cash/bids/history'] });
      const stateQueryKey = getGetLanceCashStateQueryKey();
      accountStateRefreshRef.current = true;
      refreshStateAfterAccountRef.current = false;
      let accountDataMatches = false;
      let refreshStateAfterAccount = false;
      try {
        await queryClient.cancelQueries({ queryKey: stateQueryKey, exact: true });
        const refreshedState = await stateQuery.refetch();
        accountDataMatches =
          !refreshedState.isError &&
          refreshedState.data?.user?.email.toLowerCase() === result.user.email.toLowerCase();
      } catch {
        accountDataMatches = false;
      } finally {
        refreshStateAfterAccount = refreshStateAfterAccountRef.current;
        refreshStateAfterAccountRef.current = false;
        accountStateRefreshRef.current = false;
      }
      authDialogRef.current?.close();
      if (accountDataMatches) {
        showToast(authMode === 'up' ? 'Sua conta foi criada.' : 'Você entrou na sua conta.');
        if (refreshStateAfterAccount) {
          void queryClient.invalidateQueries({ queryKey: stateQueryKey, exact: true });
        }
      } else {
        void queryClient.invalidateQueries({ queryKey: stateQueryKey, exact: true });
        showToast('Você entrou, mas não foi possível carregar seu saldo agora.');
      }
    } catch (error) {
      setAuthNotice(apiErrorMessage(error, 'Não foi possível autenticar sua conta.'));
    }
  };
  const signOut = async () => {
    try {
      await logoutMutation.mutateAsync();
      queryClient.removeQueries({ queryKey: ['/api/lance-cash/bids/history'] });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getGetAuthMeQueryKey() }),
        queryClient.invalidateQueries({ queryKey: getGetLanceCashStateQueryKey() }),
      ]);
      accountDialogRef.current?.close();
      showToast('Você saiu da sua conta.');
    } catch (error) {
      showToast(apiErrorMessage(error, 'Não foi possível sair da conta.'));
    }
  };
  const selectedPackage = state?.packages.find((item) => item.id === selectedPackageId) ?? state?.packages[0];
  const placeBid = async () => {
    if (isStateUnverified) return;
    if (!isAuthenticated) {
      openAuth();
      return;
    }
    if (!state || !currentAuction || visibleIndex !== currentIndex || currentAuction.status !== 'live') return;
    if (state.balance < 1) {
      openPurchase();
      return;
    }
    try {
      const next = await bidMutation.mutateAsync({ data: { auctionId: currentAuction.id } });
      patchState(next);
      if (navigator.vibrate) navigator.vibrate(12);
      window.requestAnimationFrame(() => {
        if (slidesRef.current) setVisibleIndex(Math.round(slidesRef.current.scrollLeft / slidesRef.current.clientWidth));
      });
      announce('Você está na frente');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Não foi possível dar seu lance.');
    }
  };
  const purchasePackage = async () => {
    if (!selectedPackage || packageMutation.isPending) return;
    try {
      if (!packageRequestRef.current || packageRequestRef.current.packageId !== selectedPackage.id) {
        packageRequestRef.current = {
          packageId: selectedPackage.id,
          requestId: window.crypto.randomUUID(),
        };
      }
      const next = await packageMutation.mutateAsync({
        data: {
          packageId: selectedPackage.id,
          requestId: packageRequestRef.current.requestId,
        },
      });
      patchState(next);
      packageRequestRef.current = null;
      purchaseDialogRef.current?.close();
      showToast(`+${selectedPackage.bids + selectedPackage.bonus} lances no seu saldo`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Não foi possível confirmar o Pix simulado.');
    }
  };

  const openProfile = () => {
    if (!state?.user) return;
    setProfileName(state.user.name);
    setPasswordCurrent('');
    setPasswordNew('');
    setPasswordConfirm('');
    setShowPasswords(false);
    setProfileErrors({});
    setAccountView('profile');
  };

  const openPasswordChange = () => {
    setPasswordCurrent('');
    setPasswordNew('');
    setPasswordConfirm('');
    setShowPasswords(false);
    setProfileErrors({});
    setAccountView('password');
  };

  const saveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = profileName.trim();
    const errors: Record<string, string> = {};
    if (name.length < 2) errors.name = 'Informe um nome com pelo menos 2 caracteres.';
    if (name.length > 120) errors.name = 'O nome deve ter no máximo 120 caracteres.';
    setProfileErrors(errors);
    const firstError = Object.keys(errors)[0];
    if (firstError) {
      document.getElementById(`profile-${firstError}`)?.focus();
      return;
    }
    const update: ProfileUpdateInput = {
      name,
    };
    setSavingProfile(true);
    try {
      const next = await profileMutation.mutateAsync({ data: update });
      patchState(next);
      await queryClient.invalidateQueries({ queryKey: getGetAuthMeQueryKey() });
      setAccountNotice('Dados atualizados.');
      setAccountView('main');
    } catch (error) {
      showToast(apiErrorMessage(error, 'Não foi possível salvar seus dados.'));
    } finally {
      setSavingProfile(false);
    }
  };

  const changePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const errors: Record<string, string> = {};
    if (!passwordCurrent) errors.current = 'Informe a senha atual.';
    if (passwordNew.length < 8) errors.new = 'A nova senha precisa ter ao menos 8 caracteres.';
    else if (passwordNew.length > 200) errors.new = 'A nova senha deve ter no máximo 200 caracteres.';
    else if (passwordNew === passwordCurrent) errors.new = 'A nova senha deve ser diferente da atual.';
    if (passwordConfirm !== passwordNew) errors.confirm = 'As senhas não coincidem.';
    setProfileErrors(errors);
    const firstError = Object.keys(errors)[0];
    if (firstError) {
      document.getElementById(`password-${firstError}`)?.focus();
      return;
    }

    const update: PasswordUpdateInput = {
      currentPassword: passwordCurrent,
      newPassword: passwordNew,
      confirmPassword: passwordConfirm,
    };
    try {
      const next = await passwordMutation.mutateAsync({ data: update });
      patchState(next);
      setPasswordCurrent('');
      setPasswordNew('');
      setPasswordConfirm('');
      setShowPasswords(false);
      setAccountNotice('Senha atualizada.');
      setAccountView('main');
    } catch (error) {
      showToast(apiErrorMessage(error, 'Não foi possível alterar sua senha.'));
    }
  };

  const redeemPrize = async (prize: LanceCashPrize) => {
    if (prize.redeemed || redeemingId !== null) return;
    setRedeemingId(prize.auctionId);
    try {
      const next = await redeemMutation.mutateAsync({ auctionId: prize.auctionId });
      patchState(next);
      announce(`Solicitação de resgate do prêmio de ${BRL2.format(prize.prize)} enviada para análise`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Não foi possível resgatar o prêmio.');
    } finally {
      setRedeemingId(null);
    }
  };

  const announce = (message: string) => {
    const live = document.getElementById('lc-live');
    if (live) live.textContent = message;
  };

  const packages = state?.packages ?? [];
  if (authQuery.isLoading || stateQuery.isLoading) return <LoadingView />;
  if (
    authQuery.isError && apiErrorStatus(authQuery.error) !== 401 ||
    stateQuery.isError && !stateQuery.data ||
    !state ||
    !visibleAuction ||
    !currentAuction
  ) {
    const isRetrying = authQuery.isFetching || stateQuery.isFetching;
    return (
      <main className="lc-error-page" role="alert" aria-labelledby="lc-error-title" aria-busy={isRetrying}>
        <header className="lc-error-brand">
          <LogoMark />
          <span>Lance Cash</span>
        </header>
        <section className="lc-error-content">
          <div className="lc-error-card">
            <span className="lc-error-icon" aria-hidden="true"><AlertCircle size={28} strokeWidth={1.8} /></span>
            <h1 id="lc-error-title" data-testid="status-load-error">Falha ao carregar esta tela</h1>
            <p className="lc-error-description" data-testid="text-load-error-guidance">Tente novamente em instantes.</p>
            <button className="lc-cta lc-error-retry" type="button" disabled={isRetrying} onClick={() => { void stateQuery.refetch(); void authQuery.refetch(); }} data-testid="button-retry-state">
              {isRetrying ? <Loader2 className="lc-sync-spinner" size={19} aria-hidden="true" /> : <RefreshCw size={19} strokeWidth={2.4} aria-hidden="true" />}
              {isRetrying ? 'Tentando novamente…' : 'Tentar novamente'}
            </button>
          </div>
        </section>
      </main>
    );
  }

  const hasPrevious = visibleIndex > 0;
  const hasNext = visibleIndex < auctions.length - 1;
  const isLoadingPreviousAuctions = loadingAuctionPages.scope === auctionScope && loadingAuctionPages.previous;
  const isLoadingNextAuctions = loadingAuctionPages.scope === auctionScope && loadingAuctionPages.next;
  const statusLabel = serverConnectionLost ? 'Desconectado'
    : stateSyncFailed ? 'Falha na sincronização'
      : !realtimeConnected ? 'Atrasado'
        : visibleAuction.status === 'live' ? visibleAuction.bidCount === 0 ? 'Aberto' : 'Ao vivo'
          : visibleAuction.status === 'ended' ? 'Encerrado' : 'Em breve';
  const statusTone = serverConnectionLost ? 'is-disconnected'
    : stateSyncFailed ? 'is-sync-error'
      : !realtimeConnected ? 'is-delayed'
        : visibleAuction.status === 'live' ? 'is-live' : 'is-neutral';
  const statusDescription = serverConnectionLost ? 'Desconectado; cronômetro pausado'
    : stateSyncFailed ? 'Falha ao atualizar o estado HTTP; WebSocket ainda conectado'
      : !realtimeConnected ? 'Atualização em tempo real atrasada; sincronização HTTP ativa'
        : visibleAuction.status === 'live' ? visibleAuction.bidCount === 0
          ? 'Disputa aberta; o primeiro lance pode ser dado agora'
          : 'Disputa ao vivo; servidor conectado'
          : visibleAuction.status === 'ended' ? 'Disputa encerrada; servidor conectado'
            : 'Disputa em breve; servidor conectado';
  const currentLeaderIsUser = currentAuction?.leader === 'Você';
  const currentIsEnded = currentAuction?.status === 'ended';
  const isVisibleCurrent = visibleIndex === currentIndex;
  const isAwaitingVerification = Boolean(
    currentAuction &&
    verificationTarget?.auctionId === currentAuction.id &&
    verificationTarget.deadlineAt === currentAuction.deadlineAt,
  );
  const showSecondaryAction = !isVisibleCurrent;
  const secondaryActionLabel = currentAuction.status === 'live' ? 'Voltar à disputa ao vivo'
      : currentAuction.status === 'ended' ? 'Voltar à disputa mais recente'
        : 'Ir para a disputa atual';
  const buttonDisabled = !isVisibleCurrent ||
    currentAuction.status !== 'live' ||
    bidMutation.isPending ||
    isAwaitingVerification ||
    isStateUnverified ||
    isAuthenticated && (!hasAccountData || currentLeaderIsUser);
  const visibleIsUpcoming = visibleAuction.status === 'upcoming';
  const visibleIsEnded = visibleAuction.status === 'ended';
  const footerUrgent = isVisibleCurrent
    && !isStateUnverified
    && !isAwaitingVerification
    && !currentIsEnded
    && currentAuction.bidCount > 0
    && !currentLeaderIsUser
    && isCurrentAuctionLow;
  const footerPrompt = isVisibleCurrent
    ? isStateUnverified && currentAuction.status === 'live'
      ? serverConnectionLost ? 'Reconectando ao servidor; lances pausados…' : 'Sincronizando estado; lances pausados…'
      : isAwaitingVerification ? 'Confirmando o resultado da disputa…'
        : currentIsEnded
          ? currentLeaderIsUser ? 'Parabéns! Você venceu esta disputa' : 'Esta disputa já foi encerrada'
          : currentAuction.bidCount === 0
            ? 'Dê o primeiro lance para iniciar a disputa'
            : currentLeaderIsUser
              ? isCurrentAuctionLow ? 'Você está na liderança! Falta pouco para vencer' : 'Você está na liderança — aguarde o tempo zerar'
              : isCurrentAuctionLow
                ? 'Última chance, dê um lance agora'
                : currentAuction.usedBids > 0
                  ? 'Dê um lance agora para retomar a liderança'
                  : 'Dê um lance agora para assumir a liderança'
    : visibleIsUpcoming || visibleIndex > currentIndex
      ? 'A disputa ainda não começou'
      : visibleIsEnded && visibleAuction.leader === 'Você'
        ? 'Parabéns! Você venceu esta disputa'
        : 'Esta disputa já foi encerrada';
  return (
    <main className="lc-app">
      <header className="lc-header">
        <div className="lc-brand"><LogoMark /> Lance Cash</div>
        <div className="lc-actions">
          {hasAccountData ? (
            <>
              <button className="lc-balance" type="button" onClick={openPurchase} aria-label={`Você tem ${state.balance} ${state.balance === 1 ? 'lance' : 'lances'}. Comprar mais`} data-testid="button-buy-bids">
                <Zap size={16} fill="currentColor" aria-hidden="true" />
                <span data-testid="text-balance">{NUMBER.format(state.balance)}<span className="lc-balance-unit"> {state.balance === 1 ? 'lance' : 'lances'}</span></span>
                <span className="lc-plus"><Plus size={16} strokeWidth={3} /></span>
              </button>
              <button className="lc-avatar" type="button" onClick={openAccount} aria-label="Abrir minha conta" aria-haspopup="dialog" data-testid="button-open-account">
                {state.user?.name.trim()[0]?.toUpperCase()}
              </button>
            </>
          ) : !isAuthenticated ? (
            <button className="lc-header-login" type="button" onClick={openAuth} aria-haspopup="dialog" data-testid="button-open-auth">
              <LogIn size={17} strokeWidth={2.5} aria-hidden="true" />
              Entrar
            </button>
          ) : null}
        </div>
      </header>

      <nav className="lc-pager" aria-label="Navegar entre disputas">
        <button className="lc-pager-button" type="button" aria-label="Disputa anterior" aria-busy={isLoadingPreviousAuctions} disabled={!hasPrevious && !hasMorePreviousAuctions} onClick={() => navigateAuctionPage('previous')} data-testid="button-previous-auction">
          {isLoadingPreviousAuctions ? <Loader2 className="lc-sync-spinner" size={18} aria-hidden="true" /> : <ChevronLeft size={20} strokeWidth={3} />}
        </button>
        <div className="lc-pager-caption">
          <span className="lc-pager-caption-line">
            <b data-testid="text-auction-position">Disputa #{NUMBER.format(visibleAuction.id)}</b>
            <span className={`lc-sync-label ${statusTone}`} role="status" aria-label={statusDescription}>
              <i aria-hidden="true" />
              {statusLabel}
            </span>
          </span>
        </div>
        <button className="lc-pager-button" type="button" aria-label="Próxima disputa" aria-busy={isLoadingNextAuctions} disabled={!hasNext && !hasMoreNextAuctions} onClick={() => navigateAuctionPage('next')} data-testid="button-next-auction">
          {isLoadingNextAuctions ? <Loader2 className="lc-sync-spinner" size={18} aria-hidden="true" /> : <ChevronRight size={20} strokeWidth={3} />}
        </button>
      </nav>

      <div
        className="lc-slides"
        ref={slidesRef}
        tabIndex={0}
        aria-label="Disputas, deslize para os lados"
        onScroll={() => {
          if (scrollFrame.current !== null) window.cancelAnimationFrame(scrollFrame.current);
          scrollFrame.current = window.requestAnimationFrame(syncVisible);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft') scrollToIndex(visibleIndex - 1);
          if (event.key === 'ArrowRight') scrollToIndex(visibleIndex + 1);
        }}
      >
        {auctions.map((auction, index) => {
          const ended = auction.status === 'ended';
          const upcoming = auction.status === 'upcoming';
          const mine = auction.leader === 'Você';
          const isActive = auction.status === 'live';
          const isOpenForFirstBid = isActive && auction.bidCount === 0;
          const prizeFormatted = BRL2.format(auction.prize).replace(/^R\$\s?/, '');
          const auctionBids = [...(historyExtra[auction.id] ?? []), ...auction.bids]
            .reduce((all, bid) => all.set(bid.number, bid), new Map<number, AuctionBid>())
            .values();
          const orderedBids = [...auctionBids].sort((a, b) => b.number - a.number);
          const isIncomingBidVisible = isVisibleCurrent
            && index === currentIndex
            && incomingBid?.auctionId === auction.id
            && incomingBid.bidNumber === auction.bidCount;
          const isVerifyingAuction = verificationTarget?.auctionId === auction.id
            && verificationTarget.deadlineAt === auction.deadlineAt;
          const isCurrentLiveAuction = auction.id === state.currentAuctionId && auction.status === 'live';
          const connectionNotice = isCurrentLiveAuction
            ? serverConnectionLost ? 'Sem conexão — cronômetro pausado'
              : stateSyncFailed ? 'Falha na sincronização — lances pausados'
                : !realtimeConnected ? 'Atualização atrasada — sincronizando'
                  : null
            : null;
          const leaderText = upcoming ? 'Em breve'
            : isVerifyingAuction ? 'Verificando resultado…'
              : isOpenForFirstBid ? 'Aberto'
              : mine ? ended ? 'Você ganhou!' : 'Você' : auction.leader;
          const kickerText = upcoming
            ? 'Lance inicial'
            : ended
              ? auction.bidCount > 0 && auction.leader
                ? `Lance vencedor #${NUMBER.format(auction.bidCount)}`
                : 'Disputa encerrada'
              : isOpenForFirstBid
                ? 'Lance inicial'
                : `Lance atual #${NUMBER.format(auction.bidCount)}`;
          const sublineText = serverConnectionLost && isVerifyingAuction
            ? 'Sem conexão — resultado ainda não confirmado'
            : isVerifyingAuction
              ? 'O servidor ainda está confirmando o resultado'
              : connectionNotice ?? (upcoming
                ? 'Aguardando a disputa começar'
                : isOpenForFirstBid
                  ? 'O primeiro lance abre a disputa'
                  : ended
                    ? mine ? `Você levou ${BRL2.format(auction.prize)}` : `Levou ${BRL2.format(auction.prize)}`
                    : `Levando ${BRL2.format(auction.prize)}`);
          const isLiveOther = isActive && !isOpenForFirstBid && !mine;
          const showEmptyBids = upcoming || (orderedBids.length === 0 && auction.bidCount === 0 && !historyBusy);
          const emptyBidMode = upcoming ? 'upcoming' : isOpenForFirstBid ? 'open' : 'ended';
          return (
            <section
              className="lc-slide"
              aria-label={`Disputa #${auction.id}`}
              key={auction.id}
              data-testid={`section-auction-${auction.id}`}
            >
              <div className="lc-slide-inner">
                <h1 className="lc-prize" aria-label={`Prêmio de ${BRL2.format(auction.prize)} em dinheiro`}>
                  <small>R$</small>{prizeFormatted.slice(0, -3)}<small className="decimal">{prizeFormatted.slice(-3)}</small>
                </h1>
                <section className={`lc-current${ended ? ' is-ended' : ''}${upcoming ? ' is-upcoming' : ''}${isOpenForFirstBid ? ' is-open' : ''}${isLiveOther ? ' is-live' : ''}${mine && !upcoming ? ' is-mine' : ''}${isCurrentLiveAuction && isStateUnverified ? ' is-stale' : ''}${isIncomingBidVisible ? ' is-new-bid' : ''}`} aria-label={isOpenForFirstBid ? 'Disputa aberta' : 'Lance atual'} aria-busy={isCurrentLiveAuction && isStateUnverified} data-testid={`status-auction-${auction.id}`}>
                  <AuctionCountdown
                    auctionId={auction.id}
                    status={auction.status}
                    deadlineAt={auction.deadlineAt}
                    serverOffsetRef={serverOffsetRef}
                    isVerifying={isVerifyingAuction}
                    isSyncUnconfirmed={isStateUnverified}
                    connectionState={isCurrentLiveAuction ? countdownConnectionState : 'healthy'}
                    onDeadline={requestDeadlineVerification}
                  />
                  <div className="lc-current-copy">
                    <div className="lc-kicker lc-kicker-roll">
                      <AnimatePresence initial={false} mode="wait">
                        <motion.span
                          className="lc-kicker-value"
                          key={`${auction.id}-${kickerText}`}
                          initial={{ y: 8, opacity: 0 }}
                          animate={{ y: 0, opacity: 1 }}
                          exit={{ y: -8, opacity: 0 }}
                          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                        >
                          {kickerText}
                        </motion.span>
                      </AnimatePresence>
                    </div>
                    <div className="lc-leader lc-leader-roll">
                      <AnimatePresence initial={false} mode="wait">
                        <motion.span
                          className="lc-leader-value"
                          key={`${auction.id}-${leaderText}`}
                          initial={{ y: '100%', opacity: 0, scale: 0.98 }}
                          animate={{ y: 0, opacity: 1, scale: 1 }}
                          exit={{ y: '-100%', opacity: 0, scale: 0.98 }}
                          transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                        >
                          {leaderText}
                        </motion.span>
                      </AnimatePresence>
                    </div>
                    <div className={`lc-subline${connectionNotice ? ` is-sync-notice is-${countdownConnectionState}` : ''}`} role={connectionNotice ? 'status' : undefined} aria-live={connectionNotice ? 'polite' : undefined}>
                      <AnimatePresence initial={false} mode="wait">
                        <motion.span
                          className="lc-subline-value"
                          key={`${auction.id}-${sublineText}`}
                          initial={{ y: 4, opacity: 0 }}
                          animate={{ y: 0, opacity: 1 }}
                          exit={{ y: -4, opacity: 0 }}
                          transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                        >
                          {sublineText}
                        </motion.span>
                      </AnimatePresence>
                    </div>
                  </div>
                  {isCurrentLiveAuction && isStateUnverified && (
                    <div className="lc-sync-overlay" role="status" aria-live="polite">
                      <Loader2 className="lc-sync-spinner" size={19} strokeWidth={2.5} aria-hidden="true" />
                      <span className="lc-sync-overlay-copy">
                        <b>{serverConnectionLost ? 'Reconectando ao servidor…' : 'Sincronizando disputa…'}</b>
                        <small>{serverConnectionLost
                          ? 'Cronômetro e lances pausados até a conexão voltar.'
                          : 'Lances pausados enquanto confirmamos os dados.'}</small>
                      </span>
                    </div>
                  )}
                </section>
                <h2 className="lc-section-title">Lances <span>{upcoming ? '' : NUMBER.format(auction.bidCount)}</span></h2>
                <ol
                  className="lc-bid-list"
                  aria-label="Lances do mais recente ao mais antigo"
                  ref={(element) => {
                    if (element) bidListRefs.current.set(auction.id, element);
                    else bidListRefs.current.delete(auction.id);
                  }}
                >
                  {showEmptyBids
                    ? (
                      <>
                        <li
                          className={`lc-bid-row lc-bid-empty-row is-${emptyBidMode}`}
                          data-testid={`empty-bids-${auction.id}`}
                        >
                          <span className="lc-bid-empty-avatar" aria-hidden="true">
                            <Gavel size={16} strokeWidth={2.2} />
                          </span>
                          <AnimatePresence initial={false} mode="wait">
                            <motion.div
                              key={emptyBidMode}
                              className="lc-bid-meta"
                              initial={{ opacity: 0, y: 4 }}
                              animate={{ opacity: 1, y: 0 }}
                              exit={{ opacity: 0, y: -4 }}
                              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                            >
                              <b>
                                {emptyBidMode === 'upcoming'
                                  ? 'Nenhum lance ainda'
                                  : emptyBidMode === 'open'
                                    ? 'Aguardando o primeiro lance'
                                    : 'Nenhum lance registrado'}
                              </b>
                              <small>
                                {emptyBidMode === 'upcoming'
                                  ? 'Os lances aparecem aqui quando a disputa começar'
                                  : emptyBidMode === 'open'
                                    ? 'Os lances aparecem aqui em tempo real'
                                    : 'Esta disputa foi encerrada sem lances'}
                              </small>
                            </motion.div>
                          </AnimatePresence>
                        </li>
                        {emptyBidMode !== 'ended' && (
                          <>
                            <li className="lc-bid-row lc-bid-ghost is-first" aria-hidden="true">
                              <span className="lc-bid-ghost-avatar" />
                              <span className="lc-bid-ghost-copy">
                                <span className="lc-bid-ghost-line is-name" />
                                <span className="lc-bid-ghost-line is-sub" />
                              </span>
                              <span className="lc-bid-ghost-line is-time" />
                            </li>
                            <li className="lc-bid-row lc-bid-ghost is-second" aria-hidden="true">
                              <span className="lc-bid-ghost-avatar" />
                              <span className="lc-bid-ghost-copy">
                                <span className="lc-bid-ghost-line is-name" />
                                <span className="lc-bid-ghost-line is-sub" />
                              </span>
                              <span className="lc-bid-ghost-line is-time" />
                            </li>
                          </>
                        )}
                      </>
                    )
                    : <>
                      {orderedBids.map((bid) => (
                        <BidRow
                          bid={bid}
                          isIncoming={incomingBid?.auctionId === auction.id && incomingBid.bidNumber === bid.number}
                          key={`${auction.id}-${bid.number}`}
                        />
                      ))}
                      {historyBusy && (
                        <li className="lc-bid-row is-footer">Carregando lances…</li>
                      )}
                      {orderedBids.length > 0 && orderedBids.length >= auction.bidCount && (
                        <li className="lc-bid-row is-footer">Início da disputa</li>
                      )}
                      <li
                        className="lc-history-sentinel"
                        ref={(element) => {
                          if (element) historySentinelRefs.current.set(auction.id, element);
                          else historySentinelRefs.current.delete(auction.id);
                        }}
                        aria-hidden="true"
                      />
                    </>}
                </ol>
              </div>
            </section>
          );
        })}
      </div>

      <footer className="lc-footer">
        <p className={footerUrgent ? 'is-urgent' : undefined}>
          <AnimatePresence initial={false} mode="wait">
            <motion.span
              className="lc-footer-prompt"
              key={footerPrompt}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            >
              {footerPrompt}
            </motion.span>
          </AnimatePresence>
        </p>
        <button className="lc-cta" type="button" onClick={() => void placeBid()} disabled={buttonDisabled} aria-busy={bidMutation.isPending || isVisibleCurrent && isStateUnverified} data-testid="button-place-bid">
          {isVisibleCurrent && isStateUnverified
            ? <><Loader2 className="lc-sync-spinner" size={16} aria-hidden="true" />{serverConnectionLost ? 'Reconectando…' : 'Sincronizando…'}</>
            : 'Dar lance'}
        </button>
        {showSecondaryAction ? (
          <button
            className="lc-cta secondary"
            type="button"
            onClick={() => scrollToIndex(currentIndex)}
            data-testid="button-secondary-auction-action"
          >
            {secondaryActionLabel}
          </button>
        ) : null}
      </footer>

      <p className="lc-visually-hidden" id="lc-live" aria-live="polite" />
      {toastText && <p className="lc-toast" role="status">{toastText}</p>}

      <dialog className="lc-dialog" ref={purchaseDialogRef} aria-labelledby="purchase-title" onClick={(event) => { if (event.target === purchaseDialogRef.current) purchaseDialogRef.current?.close(); }}>
        <div className="lc-dialog-content">
          <div className="lc-dialog-heading">
            <div><h2 id="purchase-title">Comprar lances</h2><p>{state.balance ? 'Obtenha lances para disputar prêmios nas disputas.' : 'Seu saldo acabou. Escolha um pacote para continuar.'}</p></div>
            <button className="lc-close" type="button" aria-label="Fechar" onClick={() => purchaseDialogRef.current?.close()} data-testid="button-close-purchase"><X size={16} strokeWidth={3} /></button>
          </div>
          <div className="lc-package-list">
            {packages.map((pack: LancePackage) => {
              const total = pack.bids + pack.bonus;
              const unit = pack.price / total;
              const discount = Math.round((1 - unit) * 100);
              return (
                <label className="lc-package" key={pack.id}>
                  <input type="radio" name="package" value={pack.id} checked={selectedPackage?.id === pack.id} onChange={() => setSelectedPackageId(pack.id)} data-testid={`input-package-${pack.id}`} />
                  <span className="lc-package-card">
                    <i className="lc-radio" />
                    <span className="lc-package-info">
                      <b>{NUMBER.format(total)} lances</b>
                      <small>{pack.bonus ? `${pack.bids} + ${pack.bonus} de bônus. ` : ''}{discount > 0 && <s>R$ 1,00</s>}{BRL2.format(unit)} por lance</small>
                    </span>
                    <span className="lc-package-price"><span>{BRL0.format(pack.price)}</span>{discount > 0 && <em>−{discount}%</em>}</span>
                  </span>
                  {pack.label && <em className="lc-package-label">{pack.label}</em>}
                </label>
              );
            })}
          </div>
          <button className="lc-cta lc-payment-button" type="button" disabled={!selectedPackage || packageMutation.isPending} onClick={() => void purchasePackage()} data-testid="button-simulated-pix">
            {packageMutation.isPending ? 'Confirmando Pix…' : selectedPackage ? `Pagar ${BRL0.format(selectedPackage.price)} com Pix` : 'Escolha um pacote'}
          </button>
          <p className="lc-note">Cada lance consome 1 unidade do seu saldo.</p>
        </div>
      </dialog>

      <dialog className="lc-dialog lc-account-dialog" ref={accountDialogRef} aria-labelledby="account-title" onClick={(event) => { if (event.target === accountDialogRef.current) accountDialogRef.current?.close(); }}>
        <div className="lc-dialog-content">
          <div className="lc-dialog-header-actions">
            <div className="lc-back-heading">
              {accountView !== 'main' && <button className="lc-close" type="button" aria-label="Voltar" onClick={() => {
                setAccountNotice('');
                if (accountView === 'password') {
                  setPasswordCurrent('');
                  setPasswordNew('');
                  setPasswordConfirm('');
                  setShowPasswords(false);
                  setProfileErrors({});
                  setAccountView('profile');
                } else {
                  setAccountView('main');
                }
              }} data-testid="button-account-back"><ArrowLeft size={16} strokeWidth={3} /></button>}
              <h2 id="account-title">{accountView === 'main' ? 'Minha conta' : accountView === 'prizes' ? 'Meus prêmios' : accountView === 'password' ? 'Alterar senha' : 'Meus dados'}</h2>
            </div>
            <button className="lc-close" type="button" aria-label="Fechar" onClick={() => accountDialogRef.current?.close()} data-testid="button-close-account"><X size={16} strokeWidth={3} /></button>
          </div>

          {accountView === 'main' && state.user && (
            <section className="lc-account-main">
              {accountNotice && <p className="lc-status" role="status">{accountNotice}</p>}
              <div className="lc-account-card">
                <div className="lc-account-identity">
                  <span className="lc-account-avatar" aria-hidden="true">{state.user.name.trim()[0]?.toUpperCase()}</span>
                  <span className="lc-account-identity-copy"><strong>{state.user.name}</strong><small>{state.user.email}</small></span>
                </div>
                <button className="lc-account-row" type="button" onClick={openProfile} aria-label="Editar dados da conta" data-testid="button-edit-profile">
                  <span className="lc-account-row-icon"><Pencil size={17} strokeWidth={2.2} /></span>
                  <span className="lc-account-row-label">Editar perfil</span>
                  <ChevronRight className="lc-account-chevron" size={18} strokeWidth={2.4} />
                </button>
              </div>
              <div className="lc-account-card">
                <button className="lc-account-row" type="button" onClick={() => setAccountView('prizes')} data-testid="button-open-prizes">
                  <span className="lc-account-row-icon is-accent"><TrophyMark size={18} /></span>
                  <span className="lc-account-row-label">Meus prêmios</span>
                  <span className="lc-account-row-value">{state.prizes.length ? `${state.prizes.length} ${state.prizes.length > 1 ? 'prêmios' : 'prêmio'}` : 'Nenhum ainda'}</span>
                  <ChevronRight className="lc-account-chevron" size={18} strokeWidth={2.4} />
                </button>
              </div>
              <footer className="lc-account-footer">
                <button className="lc-account-logout" type="button" onClick={() => void signOut()} disabled={logoutMutation.isPending} data-testid="button-sign-out">
                  <LogOut size={18} strokeWidth={2} />
                  {logoutMutation.isPending ? 'Saindo…' : 'Sair da conta'}
                </button>
              </footer>
            </section>
          )}

          {accountView === 'prizes' && (
            <ol className="lc-bid-list" aria-label="Prêmios conquistados">
              {state.prizes.length
                ? [...state.prizes].reverse().map((prize) => {
                  const dateLabel = new Date(prize.wonAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
                  return (
                    <li className="lc-prize-row" key={prize.auctionId} data-testid={`row-prize-${prize.auctionId}`}>
                      <span className="lc-icon-disc"><TrophyMark size={20} /></span>
                      <span className="lc-user-copy"><b>Disputa #{prize.auctionId}</b><small>{dateLabel}</small></span>
                      <span className="lc-won-value">
                        <b>{BRL2.format(prize.prize)}</b>
                        {prize.redeemed
                          ? <small className={`lc-redemption-status is-${prize.redemptionStatus ?? 'requested'}`}>
                            {prize.redemptionStatus === 'requested' ? 'Aguardando análise'
                              : prize.redemptionStatus === 'processing' ? 'Em processamento'
                                : prize.redemptionStatus === 'rejected' ? 'Resgate não aprovado'
                                  : 'Resgatado'}
                          </small>
                          : <button className="lc-redeem" type="button" disabled={redeemingId === prize.auctionId || redeemMutation.isPending} onClick={() => void redeemPrize(prize)} data-testid={`button-redeem-${prize.auctionId}`}>
                            {redeemingId === prize.auctionId ? 'Resgatando…' : 'Resgatar'}
                          </button>}
                      </span>
                    </li>
                  );
                })
                : <li className="lc-bid-row is-footer">Você ainda não ganhou nenhum prêmio. Fique na frente quando o tempo zerar!</li>}
            </ol>
          )}

          {accountView === 'profile' && (
            <form className="lc-profile-form" noValidate onSubmit={(event) => void saveProfile(event)}>
              <div className="lc-field">
                <label htmlFor="profile-name">Nome</label>
                <input id="profile-name" autoComplete="name" minLength={2} maxLength={120} value={profileName} aria-invalid={Boolean(profileErrors.name)} aria-describedby="profile-name-error" onChange={(event) => { setProfileName(event.target.value); setProfileErrors((old) => ({ ...old, name: '' })); }} data-testid="input-profile-name" />
                {profileErrors.name && <p id="profile-name-error" className="lc-field-error">{profileErrors.name}</p>}
              </div>
              <div className="lc-field">
                <label htmlFor="profile-email">E-mail</label>
                <input id="profile-email" type="email" value={state?.user?.email ?? ''} readOnly aria-readonly="true" aria-describedby="profile-email-hint" data-testid="input-profile-email" />
                <p id="profile-email-hint" className="lc-note" style={{ textAlign: 'left', marginTop: 4 }}>O e-mail não pode ser alterado.</p>
              </div>
              <button className="lc-row-button lc-profile-password" type="button" onClick={openPasswordChange} data-testid="button-open-password-change">
                <span className="lc-icon-disc"><LockKeyhole size={22} /></span>
                <span className="lc-user-copy"><b>Alterar senha</b><small>Troque a senha da sua conta</small></span>
                <ChevronRight size={18} strokeWidth={3} />
              </button>
              <button className="lc-cta lc-save" type="submit" disabled={savingProfile || profileMutation.isPending} data-testid="button-save-profile">{savingProfile ? 'Salvando…' : 'Salvar alterações'}</button>
            </form>
          )}

          {accountView === 'password' && (
            <form className="lc-profile-form lc-password-form" noValidate onSubmit={(event) => void changePassword(event)}>
              <p className="lc-note lc-password-note">Informe sua senha atual e escolha uma nova senha.</p>
              {[
                { id: 'current', label: 'Senha atual', value: passwordCurrent, change: setPasswordCurrent, auto: 'current-password', error: profileErrors.current },
                { id: 'new', label: 'Nova senha', value: passwordNew, change: setPasswordNew, auto: 'new-password', error: profileErrors.new },
                { id: 'confirm', label: 'Confirmar nova senha', value: passwordConfirm, change: setPasswordConfirm, auto: 'new-password', error: profileErrors.confirm },
              ].map((field) => (
                <div className="lc-field" key={field.id}>
                  <label htmlFor={`password-${field.id}`}>{field.label}</label>
                  <input id={`password-${field.id}`} type={showPasswords ? 'text' : 'password'} autoComplete={field.auto} maxLength={200} value={field.value} aria-invalid={Boolean(field.error)} aria-describedby={`password-${field.id}-error`} onChange={(event) => { field.change(event.target.value); setProfileErrors((old) => ({ ...old, [field.id]: '' })); }} data-testid={`input-password-${field.id}`} />
                  {field.error && <p id={`password-${field.id}-error`} className="lc-field-error">{field.error}</p>}
                </div>
              ))}
              <label className="lc-show-password"><input type="checkbox" checked={showPasswords} onChange={(event) => setShowPasswords(event.target.checked)} data-testid="input-show-passwords" />Mostrar senhas</label>
              <button className="lc-cta lc-save" type="submit" disabled={passwordMutation.isPending} data-testid="button-save-password">{passwordMutation.isPending ? 'Atualizando…' : 'Salvar nova senha'}</button>
            </form>
          )}
        </div>
      </dialog>

      <dialog
        className="lc-dialog lc-auth-dialog"
        ref={authDialogRef}
        aria-labelledby="auth-title"
        onClick={(event) => { if (event.target === authDialogRef.current) authDialogRef.current?.close(); }}
      >
        <div className="lc-dialog-content">
          <div className="lc-dialog-heading">
            <div>
              <h2 id="auth-title">
                {authMode === 'in' ? 'Entrar' : authMode === 'up' ? 'Criar conta' : 'Recuperar senha'}
              </h2>
              <p>
                {authMode === 'in'
                  ? 'Entre na sua conta para dar lances e disputar os prêmios.'
                  : authMode === 'up'
                  ? 'Crie sua conta para dar lances e disputar os prêmios.'
                  : 'Informe seu e-mail para receber as instruções de recuperação.'}
              </p>
            </div>
            <button className="lc-close" type="button" aria-label="Fechar" onClick={() => authDialogRef.current?.close()} data-testid="button-close-auth"><X size={16} strokeWidth={3} /></button>
          </div>
          {authMode === 'forgot' ? (
            <form className="lc-auth-form" noValidate onSubmit={submitForgot}>
              <div className="lc-field">
                <label htmlFor="auth-email">E-mail</label>
                <input id="auth-email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} placeholder="nome@email.com" value={authEmail} aria-invalid={Boolean(authErrors.email)} aria-describedby="auth-email-error" onChange={(event) => { setAuthEmail(event.target.value); setAuthErrors((old) => ({ ...old, email: '' })); }} data-testid="input-auth-email" />
                {authErrors.email && <p id="auth-email-error" className="lc-field-error">{authErrors.email}</p>}
              </div>
              {authNotice && <p className="lc-auth-notice" role="status" data-testid="status-auth-notice">{authNotice}</p>}
              <button className="lc-cta lc-auth-submit" type="submit" data-testid="button-submit-forgot">
                Enviar instruções
              </button>
              <p className="lc-auth-switch">
                Lembrou a senha?{' '}
                <button className="lc-auth-link" type="button" onClick={() => changeAuthMode('in')} data-testid="button-back-to-login">
                  Entrar
                </button>
              </p>
            </form>
          ) : (
            <>
              <form className="lc-auth-form" noValidate onSubmit={submitAuth}>
                {authMode === 'up' && (
                  <div className="lc-field">
                    <label htmlFor="auth-name">Nome</label>
                    <input id="auth-name" autoComplete="name" placeholder="Seu nome" value={authName} aria-invalid={Boolean(authErrors.name)} aria-describedby="auth-name-error" onChange={(event) => { setAuthName(event.target.value); setAuthErrors((old) => ({ ...old, name: '' })); }} data-testid="input-auth-name" />
                    {authErrors.name && <p id="auth-name-error" className="lc-field-error">{authErrors.name}</p>}
                  </div>
                )}
                <div className="lc-field">
                  <label htmlFor="auth-email">E-mail</label>
                  <input id="auth-email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} placeholder="nome@email.com" value={authEmail} aria-invalid={Boolean(authErrors.email)} aria-describedby="auth-email-error" onChange={(event) => { setAuthEmail(event.target.value); setAuthErrors((old) => ({ ...old, email: '' })); }} data-testid="input-auth-email" />
                  {authErrors.email && <p id="auth-email-error" className="lc-field-error">{authErrors.email}</p>}
                </div>
                <div className="lc-field">
                  <label htmlFor="auth-password">Senha</label>
                  <div className="lc-auth-password">
                    <input id="auth-password" type={authShowPassword ? 'text' : 'password'} autoComplete={authMode === 'up' ? 'new-password' : 'current-password'} placeholder={authMode === 'up' ? 'Crie uma senha' : 'Sua senha'} value={authPassword} aria-invalid={Boolean(authErrors.password)} aria-describedby="auth-password-error auth-password-hint" onChange={(event) => { setAuthPassword(event.target.value); setAuthErrors((old) => ({ ...old, password: '' })); }} data-testid="input-auth-password" />
                    <button className="lc-auth-password-toggle" type="button" aria-label={authShowPassword ? 'Ocultar senha' : 'Mostrar senha'} aria-controls="auth-password" onClick={() => setAuthShowPassword((visible) => !visible)} data-testid="button-toggle-auth-password">
                      {authShowPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                  {authErrors.password && <p id="auth-password-error" className="lc-field-error">{authErrors.password}</p>}
                  {authMode === 'up' && <p id="auth-password-hint" className="lc-auth-hint">Use pelo menos 8 caracteres.</p>}
                  {authMode === 'in' && (
                    <button className="lc-auth-link lc-auth-forgot" type="button" onClick={() => changeAuthMode('forgot')} data-testid="button-open-forgot">
                      Esqueceu a senha?
                    </button>
                  )}
                </div>
                {authNotice && <p className="lc-auth-notice" role="status" data-testid="status-auth-notice">{authNotice}</p>}
                <button className="lc-cta lc-auth-submit" type="submit" disabled={loginMutation.isPending || registerMutation.isPending} data-testid="button-submit-auth">
                  {loginMutation.isPending || registerMutation.isPending ? 'Aguarde…' : authMode === 'in' ? 'Entrar' : 'Criar conta'}
                </button>
              </form>
              <p className="lc-auth-switch">
                {authMode === 'in' ? 'Não tem conta? ' : 'Já tem conta? '}
                <button className="lc-auth-link" type="button" onClick={() => changeAuthMode(authMode === 'in' ? 'up' : 'in')} data-testid="button-switch-auth-mode">
                  {authMode === 'in' ? 'Criar conta' : 'Entrar'}
                </button>
              </p>
            </>
          )}
        </div>
      </dialog>
    </main>
  );
}

function Home() {
  return <LanceCash />;
}

function Router() {
  return (
    <ErrorBoundary resetKey={useLocation()[0]}>
      <Switch>
        <Route path="/" component={Home} />
        <Route component={NotFound} />
      </Switch>
    </ErrorBoundary>
  );
}

function App() {
  return (
    <MotionConfig reducedMotion="user">
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
            <Router />
          </WouterRouter>
          <Toaster />
        </TooltipProvider>
      </QueryClientProvider>
    </MotionConfig>
  );
}

export default App;
