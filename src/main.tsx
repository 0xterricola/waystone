import {
  lazy,
  Suspense,
  useMemo
} from 'react';

import type {
  WorldNavigation
} from './world/navigation';

import Tavern from './ui/Tavern';
import {
  invalidateCastEngagement
} from './protocol/castEngagement';
import {
  invalidateHypersnapReplies,
  reconcileReplyIndex
} from './reader/replies';
import { CastEngagement } from './ui/CastEngagement';
import {
  createDeletionDraft,
  canConfirmDeletion,
  ownsDeletionTarget,
  moveDeletionSelection,
  type DeletionDraft
} from './ui/deletionDraft';
import { isRemovedCast } from './protocol/castRemoval';

import {
  createReplyDraft,
  createOriginalCastDraft,
  inspectReplyText,
  canSubmitReply,
  moveReplySelection,
  type CastDraft
} from './ui/replyComposer';

import {
  emptyPlayerSessions,
  connectPlayerSession,
  disconnectPlayerSession,
  expirePlayerSessions,
  setPrimaryIdentity
} from './auth/playerSessions';
import {
  ActivationGuard,
  type ActivationAttempt
} from './auth/activationGuard';
import { FarcasterSignIn } from './ui/FarcasterSignIn';
import { HypersnapSignIn } from './ui/HypersnapSignIn';
import {
  useReactionPublishing,
  ReactionPublishingPanel,
  type ReactionPublishing
} from './ui/ReactionPublishing';
import type { HypersnapSession } from './auth/hypersnap';
import type { FarcasterSession } from './auth/farcaster';

import {
  selectPublishingNetwork,
  resolvePublishingSelection,
  type PublishingSelection
} from './auth/publishingSelection';

import type {
  IdentityNetwork as PublishingNetwork
} from './auth/identity';

import {
  PublishingNetworkSelector,
  shouldShowHypersnapPublishing
} from './ui/PublishingNetworkSelector';
import { useCallback as useAuthCallback } from 'react';

import { CartridgeExchange } from './ui/CartridgeExchange';
import {
  getExchangeCatalog,
  installCatalogCartridge
} from './cartridges/cartridge';
import { useImageMode, setImageMode } from './ui/imagePrivacy';
import { classifyCast } from './protocol/castKind';
import { cartridgeCurator } from './cartridges/cartridge';
import { usePersonalWorld } from './ui/PersonalWorld';
import { CharacterProfile } from './ui/CharacterProfile';
import {
  followInteractionTarget,
  desiredFollowState,
  followInteractionLabel
} from './ui/followInteraction';
import { useFollowInteraction } from './ui/useFollowInteraction';

import {
  capturePublishingInteraction,
  isPublishingInteractionCurrent,
  canPublishToInteractionTarget,
  type PublishingInteraction
} from './ui/publishingInteraction';
import { useReplies } from './reader/useReplies';
import {
  collectArrivals, reconcileUnread
} from './reader/notifications';
import { DialogueText } from './ui/DialogueText';
import { Attachments, QuotedCast } from './ui/Attachments';
import { AUDIO_PALETTES } from './audio/palettes';
import {
  findDuplicateCartridge, importCartridgeFile
} from './cartridges/cartridge';

import {
  StrictMode, useEffect, useState,
  useRef, useLayoutEffect
} from 'react';
import {
  useGamepad, type GamepadAction
} from './input/gamepad';
import { createRoot } from 'react-dom/client';
import {
  useCombinedFirehose,
  useSourceFilter,
  mergeByHash
} from './protocol/sources';
import { useCartridgeHistory } from './cartridges/history';
import { getProfile, type Cast, type Profile } from './protocol/api';
import {
  type Cartridge,
  loadLibrary,
  saveLibrary,
  importCartridge,
  exportCartridge
} from './cartridges/cartridge';
import {
  applyTheme, loadTheme, saveTheme,
  BUILTIN_THEMES, type Theme,
  loadCustomThemes, saveCustomThemes,
  addCustomTheme, removeCustomTheme,
  isBuiltinTheme, exportTheme
} from './themes/theme';
import './styles.css';
import { TitleLandscape } from './ui/TitleLandscape';
import { CartridgeArt } from './ui/CartridgeArt';
import { Portrait } from './ui/Portrait';
import {
  audioEnabled, setAudioEnabled,
  unlockAudio, playSound,
  getAudioPalette, setAudioPalette,
  isMusicEnabled, setMusicEnabled,
  getMusicVolume, setMusicVolume,
  getEffectsVolume, setEffectsVolume
} from './ui/audio';
import './ui/retro.css';

type InputAction =
  | 'next'
  | 'previous'
  | 'eject'
  | 'latest'
  | 'explore';

function Post({ cast }: { cast: Cast }) {
  const [profile, setProfile] = useState<Profile>();

  useEffect(() => {
    let active = true;
    getProfile(cast.network, cast.fid)
      .then(p => {
        if (active) setProfile(p);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [cast.network, cast.fid]);

  return (
    <article className="cast">
      <div className="cast-kind-row">
        {classifyCast(cast).map(kind => (
          <span
            key={kind}
            className={`cast-kind cast-kind-${kind}`}
          >
            <span aria-hidden="true">
              {kind === 'reply' ? '↳' :
                kind === 'quote' ? '❝' : '◇'}
            </span>
            {kind === 'reply' ? 'REPLY CAST' :
              kind === 'quote' ? 'QUOTE CAST' : 'CAST'}
          </span>
        ))}
      </div>
      <div className="dialogue-character">
        <Portrait
          identity={`${cast.network}:${cast.fid}`}
          url={profile?.pfp}
        />

        <div className="character-identity">
          {profile?.display && (
            <strong className="character-name">
              {profile.display}
            </strong>
          )}
          <div className="author">
            @{profile?.username ?? cast.fid}
          </div>
          <div className="metadata">
            {new Date(cast.ts).toLocaleString()}
          </div>
        </div>
      </div>

      {cast.parent && (
        <div className="parent-context">
          <QuotedCast
            network={cast.network}
            reference={cast.parent}
            label="REPLYING TO"
          />
        </div>
      )}

      <DialogueText text={cast.text} />

      <Attachments
        embeds={cast.embeds}
        network={cast.network}
      />

      <CastEngagement cast={cast} />
    </article>
  );
}

function scrollReader(delta: number): boolean {
  const console = document.querySelector<HTMLElement>('.console');

  if (!console) return false;

  const reading = console.querySelector(
    ':scope > article.cast, :scope > .conversation-parent'
  );

  if (!reading) return false;

  if (delta === 0) return true;

  const post = console.querySelector<HTMLElement>(
    ':scope > article.cast'
  );

  if (
    post &&
    /auto|scroll/.test(getComputedStyle(post).overflowY)
  ) {
    post.scrollTop += delta;
  } else if (
    /auto|scroll/.test(getComputedStyle(console).overflowY)
  ) {
    console.scrollTop += delta;
  } else {
    window.scrollBy({
      top: delta,
      behavior: 'instant'
    });
  }

  return true;
}

const ExperimentalLivingAtlas = import.meta.env.DEV
  ? lazy(() => import('./ui/LivingAtlas'))
  : null;

function Reader({
  onWorldNavigation,
  publishing,
  cartridge,
  onEject,
  controller,
  paused,
  includeLiveReplies
}: {
  onWorldNavigation?: (
    navigation: WorldNavigation | null
  ) => void;

  publishing: ReactionPublishing;
  includeLiveReplies: boolean;
  cartridge: Cartridge | 'live';
  onEject: () => void;
  paused: boolean;
  controller: {
    current: ((action: InputAction) => void) | null
  };
}) {
  const feed = useCombinedFirehose();
  const source = cartridge === 'live'
    ? 'combined'
    : cartridge.network;

  const history = useCartridgeHistory(cartridge);

  const merged = mergeByHash(
    [...history.casts, ...feed.casts].map(c => ({
      network: c.network,
      casts: [c]
    }))
  );

  const candidates = merged.filter(c =>
    !isRemovedCast(feed.removed, c) &&
    (
      cartridge === 'live'
        ? (includeLiveReplies || !(c.parent || c.parentUrl))
        : (
          cartridge.accounts.includes(c.fid) &&
          (!cartridge.hideReplies || !c.parent)
        )
    )
  );

  const { shown } = useSourceFilter(candidates, source);
  const [selectedHash, setSelectedHash] =
    useState<string | null>(null);

  const [initializing, setInitializing] = useState(true);
  const knownHashes = useRef(new Set<string>());
  const [unreadHashes, setUnreadHashes] =
    useState<ReadonlySet<string>>(() => new Set());

  const index = initializing
    ? 0
    : Math.max(
        0,
        shown.findIndex(c => c.hash === selectedHash)
      );

  const cast = shown[index];
  const [conversationPath, setConversationPath] =
    useState<Array<{
      parent: Cast;
      replies: Cast[];
      index: number;
    }>>([]);

  const [feedAnchor, setFeedAnchor] =
    useState<string | null>(null);

  const replyPreview = useReplies(
    conversationPath.length === 0 ? cast : undefined
  );
  const replyCount = replyPreview.result?.replies.length ?? 0;
  const canExplore = replyPreview.status === 'ready' && replyCount > 0;

  const [conversation, setConversation] =
    useState<Cast | null>(null);
  const [cachedReplies, setReplies] = useState<Cast[]>([]);
  const replies = cachedReplies.filter(
    item => !isRemovedCast(feed.removed, item)
  );
  const [replyIndex, setReplyIndex] = useState(0);
  const [repliesLoading, setRepliesLoading] = useState(false);
  const [repliesError, setRepliesError] = useState(false);

  const reply = replies[
    Math.min(replyIndex, Math.max(0, replies.length - 1))
  ];

  const conversationReplyPreview = useReplies(
    conversation ?? undefined
  );

  // Reconcile confirmed-write invalidation and restored
  // ancestor conversations without replacing the current
  // reader location or interaction target.
  useLayoutEffect(() => {
    if (!conversation ||
        conversationReplyPreview.status !== 'ready' ||
        !conversationReplyPreview.result) {
      return;
    }

    const incoming = conversationReplyPreview.result.replies;

    if (incoming === cachedReplies) return;

    const visible = incoming.filter(
      item => !isRemovedCast(feed.removed, item)
    );

    const nextIndex = reconcileReplyIndex(
      reply,
      replyIndex,
      visible
    );

    setReplies(incoming);
    setReplyIndex(nextIndex);
  }, [
    conversation,
    conversationReplyPreview.status,
    conversationReplyPreview.result
  ]);

  useLayoutEffect(() => {
    if (replyIndex >= replies.length) {
      setReplyIndex(Math.max(0, replies.length - 1));
    }
  }, [replyIndex, replies.length]);

  const [interactionOpen, setInteractionOpen] = useState(false);
  const [interactionSelection, setInteractionSelection] = useState(0);
  const reactionTarget = useRef<Cast | null>(null);

  const [deletionDraft, setDeletionDraft] =
    useState<DeletionDraft | null>(null);

  const [deletionSelection, setDeletionSelection] = useState(0);
  const [deletionPending, setDeletionPending] = useState(false);
  const deletionLock = useRef(false);

  const deletionReady = !!deletionDraft &&
    !deletionPending &&
    canConfirmDeletion(deletionDraft, {
      ...publishing,
      paused
    });

  function cancelDeletion() {
    if (deletionLock.current) {
      publishing.cancel();
      return;
    }

    setDeletionDraft(null);
  }

  async function confirmDeletion() {
    if (!deletionDraft ||
        !deletionReady ||
        deletionLock.current) return;

    deletionLock.current = true;
    setDeletionPending(true);

    const snapshot = deletionDraft;

    try {
      const confirmed = await publishing.removeCast(
        snapshot.target,
        snapshot.actor,
        snapshot.authorization
      );

      if (confirmed) {
        if (snapshot.parent) {
          invalidateCastEngagement(snapshot.parent);
          invalidateHypersnapReplies(snapshot.parent);
        }

        setDeletionDraft(null);
        setInteractionOpen(false);
        reactionTarget.current = null;
      }
    } finally {
      deletionLock.current = false;
      setDeletionPending(false);
    }
  }

  function selectDeletion(selection: number) {
    if (paused) return;

    if (selection === 0) cancelDeletion();
    else if (selection === 1) void confirmDeletion();
  }

  const [replyDraft, setReplyDraft] =
    useState<CastDraft | null>(null);

  const [composerSelection, setComposerSelection] =
    useState(0);

  const [replySubmitting, setReplySubmitting] =
    useState(false);

  const replySubmitLock = useRef(false);
  const replyInput = useRef<HTMLTextAreaElement>(null);

  const draftStatus = replyDraft
    ? inspectReplyText(replyDraft.text)
    : null;

  const replyReady = !!replyDraft &&
    !replySubmitting &&
    canSubmitReply(replyDraft, {
      phase: publishing.phase,
      actor: publishing.actor,
      authorization: publishing.authorization,
      connected: publishing.connected,
      busy: publishing.busy,
      paused
    });

  useLayoutEffect(() => {
    if (replyDraft && composerSelection === 0 && !paused) {
      replyInput.current?.focus();
    }
  }, [!!replyDraft, composerSelection, paused]);

  const draftAuthorizationValid = !!replyDraft &&
    publishing.connected &&
    publishing.phase === 'active' &&
    publishing.actor === replyDraft.actor &&
    publishing.authorization === replyDraft.authorization;

  async function submitReply() {
    if (!replyDraft ||
        !replyReady ||
        replySubmitLock.current) {
      return;
    }

    replySubmitLock.current = true;
    setReplySubmitting(true);

    const snapshot = replyDraft;

    try {
      const confirmed = snapshot.kind === 'reply'
        ? await publishing.publishReply(
            snapshot.parent,
            snapshot.text,
            snapshot.actor,
            snapshot.authorization
          )
        : await publishing.publishOriginalCast(
            snapshot.text,
            snapshot.actor,
            snapshot.authorization
          );

      if (confirmed) {
        setReplyDraft(null);
      }
    } finally {
      replySubmitLock.current = false;
      setReplySubmitting(false);
    }
  }

  function cancelReply() {
    if (replySubmitLock.current) {
      publishing.cancel();
      return;
    }

    setReplyDraft(null);
  }

  function selectComposer(selection: number) {
    if (paused) return;

    if (selection === 0) {
      if (!replySubmitLock.current) {
        setComposerSelection(0);
        replyInput.current?.focus();
      }
    } else if (selection === 1) {
      void submitReply();
    } else if (selection === 2) {
      cancelReply();
    }
  }
  const [character, setCharacter] = useState<Cast | null>(null);
  const [personalWorld, setPersonalWorld] =
    useState<Cast | null>(null);
  const [worldIndex, setWorldIndex] = useState(0);

  useLayoutEffect(() => {
    if (!import.meta.env.DEV || !onWorldNavigation) return;

    onWorldNavigation(
      personalWorld
        ? {
            kind: 'personal',
            identity: {
              network: personalWorld.network,
              fid: String(personalWorld.fid)
            }
          }
        : null
    );

    return () => onWorldNavigation(null);
  }, [personalWorld, onWorldNavigation]);

  const worldResult = usePersonalWorld(personalWorld);
  const world = {
    ...worldResult,
    casts: worldResult.casts.filter(
      item => !isRemovedCast(feed.removed, item)
    )
  };

  const worldCast = personalWorld
    ? world.casts[Math.min(
        worldIndex, Math.max(0, world.casts.length - 1)
      )]
    : undefined;

  useLayoutEffect(() => {
    if (worldIndex >= world.casts.length) {
      setWorldIndex(Math.max(0, world.casts.length - 1));
    }
  }, [worldIndex, world.casts.length]);

  function enterPersonalWorld() {
    if (!character || paused) return;
    setWorldIndex(0);
    setPersonalWorld(character);
  }

  function exitPersonalWorld() {
    setPersonalWorld(null);
    setWorldIndex(0);
  }

  const interactionTarget = conversation ? reply : cast;

  const interactionAuthority =
    useRef<PublishingInteraction | null>(null);

  const interactionAuthorized =
    interactionOpen &&
    !paused &&
    !publishing.busy &&
    isPublishingInteractionCurrent(
      interactionAuthority.current,
      publishing,
      reactionTarget.current
    );

  const interactionTargetAuthorized =
    interactionAuthorized &&
    canPublishToInteractionTarget(
      interactionAuthority.current
    );

  const followTarget = interactionOpen
    ? followInteractionTarget(
        reactionTarget.current,
        publishing.actor
      )
    : null;

  const followEnabled =
    interactionTargetAuthorized &&
    interactionOpen &&
    !paused &&
    publishing.phase === 'active' &&
    publishing.connected &&
    !!publishing.authorization &&
    !publishing.busy &&
    !!followTarget;

  const followStatus = useFollowInteraction(
    publishing.actor,
    followTarget,
    publishing.authorization,
    followEnabled,
    publishing.followRevision
  );

  const canFollowTarget =
    followEnabled &&
    desiredFollowState(followStatus) !== null &&
    !!reactionTarget.current &&
    !isRemovedCast(feed.removed, reactionTarget.current);

  const canDeleteTarget =
    interactionTargetAuthorized &&
    publishing.phase === 'active' &&
    publishing.connected &&
    !!publishing.authorization &&
    !publishing.busy &&
    !paused &&
    ownsDeletionTarget(reactionTarget.current, publishing.actor) &&
    !!reactionTarget.current &&
    !isRemovedCast(feed.removed, reactionTarget.current);

  // A cached conversation cannot resurrect a removed parent.
  useLayoutEffect(() => {
    const removedParent = (
      conversation && isRemovedCast(feed.removed, conversation)
    ) || conversationPath.some(frame =>
      isRemovedCast(feed.removed, frame.parent)
    );

    if (removedParent) {
      setConversation(null);
      setConversationPath([]);
      setFeedAnchor(null);
      setReplies([]);
      setReplyIndex(0);
      setInteractionOpen(false);
      reactionTarget.current = null;
    }

    if (reactionTarget.current &&
        isRemovedCast(feed.removed, reactionTarget.current)) {
      setInteractionOpen(false);
      reactionTarget.current = null;
    }
  }, [feed.removed, conversation, conversationPath]);
  const branchPreview = useReplies(reply);
  const branchCount = branchPreview.result?.replies.length ?? 0;

  const canDescend =
    !!reply &&
    branchPreview.status === 'ready' &&
    branchCount > 0 &&
    conversationPath.length < 16 &&
    !conversationPath.some(frame =>
      frame.parent.network === reply.network &&
      frame.parent.hash.toLowerCase() === reply.hash.toLowerCase()
    ) &&
    conversation?.hash.toLowerCase() !== reply.hash.toLowerCase();
  const selectedBranch = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (conversation) {
      selectedBranch.current?.scrollIntoView({
        behavior: 'instant',
        block: 'nearest',
        inline: 'center'
      });
    }
  }, [conversation, replyIndex, replies]);

  function openConversation() {
    if (!cast || conversation || !canExplore) return;

    setFeedAnchor(cast.hash);
    setSelectedHash(cast.hash);
    setInitializing(false);
    setConversationPath([]);
    setReplies(replyPreview.result!.replies);
    setReplyIndex(0);
    setRepliesError(false);
    setRepliesLoading(false);
    setConversation(cast);
  }

  function descendConversation() {
    if (!conversation || !reply || !canDescend) return;

    setConversationPath(path => [
      ...path,
      {
        parent: conversation,
        replies,
        index: replyIndex
      }
    ]);

    setConversation(reply);
    setReplies(branchPreview.result!.replies);
    setReplyIndex(0);
    setRepliesError(false);
    setRepliesLoading(false);
  }

  function closeConversation() {
    if (!conversation) return;

    const previous =
      conversationPath[conversationPath.length - 1];

    if (previous) {
      setConversation(previous.parent);
      setReplies(previous.replies);
      setReplyIndex(previous.index);
      setConversationPath(path => path.slice(0, -1));
      return;
    }

    setSelectedHash(feedAnchor ?? conversation.hash);
    setFeedAnchor(null);
    setConversationPath([]);
    setConversation(null);
    setReplies([]);
    setReplyIndex(0);
    setRepliesLoading(false);
    setRepliesError(false);
  }

  useEffect(() => {
    const leonidaPost = document.querySelector<HTMLElement>(
      'html[data-theme="waystone.leonida"] .console > article.cast'
    );

    if (leonidaPost) {
      leonidaPost.scrollTop = 0;
    }

    window.scrollTo({
      top: 0,
      behavior: 'instant'
    });
  }, [
    cast?.hash, conversation?.hash,
    character?.fid, personalWorld?.fid, worldCast?.hash
  ]);

  useEffect(() => {
    const liveHashes = new Set(feed.casts.map(c => c.hash));
    const visibleHashes = new Set(shown.map(c => c.hash));
    const arrivals = collectArrivals(
      shown,
      liveHashes,
      knownHashes.current,
      cast,
      !initializing && !history.loading
    );

    for (const item of shown) {
      knownHashes.current.add(item.hash);
    }

    setUnreadHashes(previous => reconcileUnread(
      previous,
      visibleHashes,
      arrivals,
      cast?.hash
    ));
  }, [
    shown, feed.casts, cast?.hash, cast?.ts,
    initializing, history.loading
  ]);

  useEffect(() => {
    if (!cast) return;

    if (initializing) {
      if (!history.loading) {
        setSelectedHash(cast.hash);
        setInitializing(false);
      }
      return;
    }

    if (selectedHash !== cast.hash) {
      setSelectedHash(cast.hash);
    }
  }, [
    cast?.hash, selectedHash,
    initializing, history.loading
  ]);

  const interactionOptions = [
    'View character',
    'Explore conversation',
    'Return'
  ];

  const conversationAvailable =
    conversation ? canDescend : canExplore;

  function selectInteraction(selection: number) {
    if (selection >= 3 && selection <= 10) {
      if (
        !interactionOpen ||
        paused ||
        publishing.busy ||
        !isPublishingInteractionCurrent(
          interactionAuthority.current,
          publishing,
          reactionTarget.current
        ) ||
        (
          selection !== 8 &&
          !canPublishToInteractionTarget(
            interactionAuthority.current
          )
        )
      ) return;
    }

    if (selection === 10) {
      const desired = desiredFollowState(followStatus);

      if (!canFollowTarget ||
          desired === null ||
          !followTarget ||
          !publishing.actor ||
          !publishing.authorization ||
          followInteractionTarget(
            reactionTarget.current,
            publishing.actor
          ) !== followTarget) return;

      void publishing.setFollow(
        followTarget,
        desired,
        publishing.actor,
        publishing.authorization
      );

      return;
    }

    if (selection === 9) {
      if (!canDeleteTarget ||
          !reactionTarget.current ||
          !publishing.actor ||
          !publishing.authorization) return;

      setDeletionDraft(createDeletionDraft(
        reactionTarget.current,
        publishing.actor,
        publishing.authorization
      ));

      setDeletionSelection(0);
      return;
    }

    if (selection === 2) {
      setInteractionOpen(false);
      return;
    }

    if (selection === 8) {
      if (paused ||
          cartridge !== 'live' ||
          publishing.busy ||
          publishing.phase !== 'active' ||
          !publishing.connected ||
          !publishing.actor ||
          !publishing.authorization) return;

      setReplyDraft(createOriginalCastDraft(
        publishing.actor,
        publishing.authorization
      ));

      setComposerSelection(0);
      return;
    }
    if (selection >= 3 && selection <= 7) {
      const target = reactionTarget.current;

      if (
        paused ||
        !target ||
        publishing.busy ||
        publishing.phase !== 'active' ||
        !publishing.connected ||
        !Number.isSafeInteger(target.fid) ||
        target.fid <= 0
      ) {
        return;
      }

      const selectedTarget = {
        fid: String(target.fid),
        hash: target.hash
      };

      if (selection === 7) {
        if (!publishing.actor ||
            !publishing.authorization) return;

        setReplyDraft(createReplyDraft({
          ...selectedTarget,
          text: target.text
        }, publishing.actor, publishing.authorization));

        setComposerSelection(0);
        return;
      }

      const authority = interactionAuthority.current;

      if (!authority) return;

      const boundTarget = Object.freeze({
        ...selectedTarget,
        network: target.network
      });

      if (selection <= 4) {
        void publishing.setLike(
          boundTarget,
          selection === 3,
          authority.actor,
          authority.authorization
        );
      } else {
        void publishing.setRecast(
          boundTarget,
          selection === 5,
          authority.actor,
          authority.authorization
        );
      }

      return;
    }

    if (!interactionTarget) return;

    if (selection === 0) {
      setCharacter(interactionTarget);
      setInteractionOpen(false);
    } else if (selection === 1) {
      if (!conversationAvailable) return;
      setInteractionOpen(false);

      if (conversation) {
        descendConversation();
      } else {
        openConversation();
      }
    } else {
      setInteractionOpen(false);
    }
  }

  function dispatch(action: InputAction) {
    if (paused) return;

    if (deletionDraft) {
      if (action === 'eject') {
        cancelDeletion();
      } else if (deletionLock.current) {
        return;
      } else if (action === 'explore') {
        selectDeletion(deletionSelection);
      } else if (action === 'next' || action === 'previous') {
        setDeletionSelection(moveDeletionSelection(action));
      }

      return;
    }

    if (replyDraft) {
      if (action === 'eject') {
        cancelReply();
      } else if (replySubmitLock.current) {
        return;
      } else if (action === 'explore') {
        selectComposer(composerSelection);
      } else if (action === 'next' || action === 'previous') {
        replyInput.current?.blur();

        setComposerSelection(current =>
          moveReplySelection(current, action)
        );
      }

      return;
    }

    if (personalWorld) {
      if (action === 'eject') {
        exitPersonalWorld();
      } else if (action === 'next') {
        setWorldIndex(i =>
          Math.min(Math.max(0, world.casts.length - 1), i + 1)
        );
      } else if (action === 'previous') {
        setWorldIndex(i => Math.max(0, i - 1));
      } else if (action === 'latest') {
        setWorldIndex(0);
      }
      return;
    }

    if (character) {
      if (action === 'eject') {
        setCharacter(null);
      } else if (action === 'explore') {
        enterPersonalWorld();
      }
      return;
    }

    if (interactionOpen) {
      if (action === 'eject') {
        setInteractionOpen(false);
      } else if (action === 'explore') {
        selectInteraction(interactionSelection);
      } else if (action === 'next' || action === 'previous') {
        const available = reactionTarget.current
          ? conversationAvailable
            ? [0, 1, 2, 3, 4, 5, 6, 7]
            : [0, 2, 3, 4, 5, 6, 7]
          : [2];

        if (cartridge === 'live') available.push(8);
        if (canDeleteTarget) available.push(9);
        if (followTarget) available.push(10);

        setInteractionSelection(current => {
          const index = available.indexOf(current);
          const offset = action === 'next' ? 1 : -1;
          return available[
            Math.max(0, Math.min(
              available.length - 1, index + offset
            ))
          ];
        });
      }
      return;
    }

    if (action === 'explore') {
      if (!interactionTarget && cartridge !== 'live') return;

      reactionTarget.current = interactionTarget
        ? Object.freeze({ ...interactionTarget })
        : null;

      interactionAuthority.current =
        capturePublishingInteraction(
          publishing,
          reactionTarget.current
        );

      setInteractionSelection(interactionTarget ? 0 : 8);
      setInteractionOpen(true);
      return;
    }

    if (conversation) {
      if (action === 'eject') {
        closeConversation();
      } else if (action === 'next') {
        setReplyIndex(i =>
          Math.min(Math.max(0, replies.length - 1), i + 1)
        );
      } else if (action === 'previous') {
        setReplyIndex(i => Math.max(0, i - 1));
      }
      return;
    }

    if (action === 'eject') {
      onEject();
      return;
    }

    if (action === 'latest') {
      setUnreadHashes(new Set());

      if (shown[0]) {
        setSelectedHash(shown[0].hash);
        setInitializing(false);
      }
      return;
    }

    const offset = action === 'next' ? 1 : -1;
    const target = shown[index + offset];

    if (target) {
      setSelectedHash(target.hash);
      setInitializing(false);
    }
  }

  useLayoutEffect(() => {
    controller.current = dispatch;
    return () => { controller.current = null; };
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (paused || event.defaultPrevented ||
          event.isComposing) return;

      if (deletionDraft) {
        if (event.key === 'Escape') {
          event.preventDefault();
          cancelDeletion();
        } else if ([
          'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'
        ].includes(event.key)) {
          event.preventDefault();

          if (!deletionLock.current) {
            setDeletionSelection(moveDeletionSelection(
              event.key === 'ArrowRight' ||
              event.key === 'ArrowDown' ? 'next' : 'previous'
            ));
          }
        }

        // Native button activation only. No global Enter deletion.
        return;
      }

      if (replyDraft) {
        const target = event.target;

        if (target instanceof HTMLTextAreaElement) {
          if (event.key === 'Escape') {
            event.preventDefault();
            target.blur();
            setComposerSelection(0);
          }

          return;
        }

        if (event.key === 'Escape') {
          event.preventDefault();
          cancelReply();
        } else if (
          event.key === 'ArrowLeft' ||
          event.key === 'ArrowRight' ||
          event.key === 'ArrowUp' ||
          event.key === 'ArrowDown'
        ) {
          event.preventDefault();

          if (!replySubmitLock.current) {
            setComposerSelection(current =>
              moveReplySelection(
                current,
                event.key === 'ArrowRight' ||
                event.key === 'ArrowDown'
                  ? 'next'
                  : 'previous'
              )
            );
          }
        }

        // Never submit from the global Enter shortcut.
        return;
      }

      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) ||
          target.isContentEditable
        )
      ) return;

      if (
        event.key === 'ArrowUp' ||
        event.key === 'ArrowDown'
      ) {
        const delta = event.key === 'ArrowDown' ? 48 : -48;

        if (scrollReader(delta)) {
          event.preventDefault();
          return;
        }
      }

      const actions: Record<string, InputAction> = {
        ArrowDown: 'next',
        ArrowRight: 'next',
        ArrowUp: 'previous',
        ArrowLeft: 'previous',
        Home: 'latest',
        Escape: 'eject'
      };

      if (
        event.key === 'Enter' &&
        !event.repeat &&
        !(target instanceof HTMLButtonElement) &&
        !(target instanceof HTMLAnchorElement)
      ) {
        event.preventDefault();
        dispatch('explore');
        return;
      }

      const action = actions[event.key];
      if (action) {
        event.preventDefault();
        dispatch(action);
      }
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    shown, index, onEject, paused,
    conversation, replies, replyIndex,
    conversationPath, feedAnchor,
    branchPreview, replyPreview,
    character, interactionOpen, interactionSelection,
    personalWorld, world, worldIndex, publishing,
    replyDraft, replySubmitting, composerSelection,
    deletionDraft, deletionSelection, deletionPending, deletionReady,
    followTarget, followStatus, canFollowTarget
  ]);

  if (personalWorld) {
    return (
      <>
        <div className="hud">
          <span>PERSONAL WORLD</span>
          <span>{world.status.toUpperCase()}</span>
          <span>
            {worldCast ? worldIndex + 1 : 0}/{world.casts.length}
          </span>
        </div>

        {worldCast ? (
          <Post
            key={`${worldCast.network}:${worldCast.hash}`}
            cast={worldCast}
          />
        ) : (
          <div className="empty">
            {world.status === 'loading'
              ? 'Discovering personal world…'
              : world.status === 'error'
                ? 'Personal world unavailable.'
                : 'No original casts found.'}
          </div>
        )}

        <div className="controls">
          <button
            disabled={worldIndex === 0}
            onClick={() => dispatch('previous')}
          >← Newer</button>

          <button onClick={() => dispatch('eject')}>
            Return
          </button>

          <button
            disabled={worldIndex + 1 >= world.casts.length}
            onClick={() => dispatch('next')}
          >Older →</button>
        </div>

        <p className="gamepad-hints">
          ↑ ↓ Scroll · ← → Navigate · △ Latest · ○ Profile
        </p>
      </>
    );
  }

  if (character) {
    return (
      <CharacterProfile
        key={`${character.network}:${character.fid}`}
        cast={character}
        onExplore={enterPersonalWorld}
        onReturn={() => setCharacter(null)}
      />
    );
  }

  if (deletionDraft) {
    return (
      <section className="cast reply-composer">
        <small className="conversation-label">
          DELETE CAST
        </small>

        <section className="reply-parent-preview">
          <small>Hypersnap #{deletionDraft.actor}</small>
          <small>{deletionDraft.target.hash}</small>
          <p>{deletionDraft.text}</p>
        </section>

        <p>
          Remove this cast from Hypersnap?
          Copies retained elsewhere may remain accessible.
        </p>

        {!deletionReady && !deletionPending && (
          <small role="alert">
            Deletion unavailable. Verify any unresolved operation.
          </small>
        )}

        {[
          deletionPending ? 'Cancel pending deletion' : 'Cancel',
          'Confirm deletion'
        ].map((label, i) => (
          <button
            key={i}
            type="button"
            className={
              deletionSelection === i
                ? 'interaction-option selected'
                : 'interaction-option'
            }
            disabled={paused || (i === 1 && !deletionReady)}
            onFocus={() => {
              if (!deletionLock.current) setDeletionSelection(i);
            }}
            onKeyDown={event => {
              if (event.repeat &&
                  (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault();
              }
            }}
            onClick={() => selectDeletion(i)}
          >
            {deletionSelection === i ? '◆' : '◇'} {label}
          </button>
        ))}

        {deletionPending && (
          <small role="status">
            Confirming deletion on both nodes…
          </small>
        )}

        {publishing.message && (
          <small role="status">{publishing.message}</small>
        )}

        <p className="gamepad-hints">
          D-pad Navigate · ✕ Select · ○ Cancel
        </p>
      </section>
    );
  }

  if (replyDraft && draftStatus) {
    return (
      <section className="cast reply-composer">
        <small className="conversation-label">
          {replyDraft.kind === 'reply'
            ? 'COMPOSE REPLY'
            : 'COMPOSE CAST'}
        </small>

        {replyDraft.kind === 'reply' && (
          <section className="reply-parent-preview">
            <small>REPLYING TO #{replyDraft.parent.fid}</small>
            <small>{replyDraft.parent.hash}</small>
            <p>{replyDraft.parentText}</p>
          </section>
        )}

        {!draftAuthorizationValid && (
          <small role="alert">
            Authorization changed or expired.
            Draft retained. Cancel to start a new draft.
            Verify any unresolved publication before retrying.
          </small>
        )}

        <small>
          Acting as Hypersnap #{replyDraft.actor}
        </small>

        <textarea
          ref={replyInput}
          aria-label={
            replyDraft.kind === 'reply' ? 'Reply text' : 'Cast text'
          }
          value={replyDraft.text}
          disabled={paused || replySubmitting}
          readOnly={!draftAuthorizationValid}
          maxLength={640}
          rows={5}
          placeholder={
            replyDraft.kind === 'reply'
              ? 'Write your reply…'
              : 'Write your cast…'
          }
          onFocus={() => setComposerSelection(0)}
          onChange={event => {
            const text = event.target.value;

            setReplyDraft(current => current
              ? { ...current, text }
              : null
            );
          }}
          onKeyDown={event => {
            if (event.key === 'Escape' &&
                !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.blur();
            }

            event.stopPropagation();
          }}
        />

        <small
          className={
            draftStatus.remaining < 0
              ? 'reply-byte-count invalid'
              : 'reply-byte-count'
          }
        >
          {draftStatus.bytes}/320 UTF-8 bytes
        </small>

        {!draftStatus.valid && replyDraft.text.length > 0 && (
          <small role="alert">{draftStatus.error}</small>
        )}

        {[
          draftAuthorizationValid ? 'Edit text' : 'View draft',
          replyDraft.kind === 'reply'
            ? 'Publish reply'
            : 'Publish cast',
          replySubmitting
            ? 'Cancel pending publication'
            : 'Cancel'
        ].map((label, i) => (
          <button
            key={i}
            type="button"
            className={
              composerSelection === i
                ? 'interaction-option selected'
                : 'interaction-option'
            }
            disabled={
              paused ||
              (i === 0 && replySubmitting) ||
              (i === 1 && !replyReady)
            }
            onKeyDown={event => {
              if (event.repeat &&
                  (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault();
              }
            }}
            onClick={() => {
              setComposerSelection(i);
              selectComposer(i);
            }}
          >
            {composerSelection === i ? '◆' : '◇'}
            {' '}{label}
          </button>
        ))}

        {replySubmitting && (
          <small role="status">
            Publishing and confirming cast…
          </small>
        )}

        {publishing.message && (
          <small role="status">{publishing.message}</small>
        )}

        <p className="gamepad-hints">
          Keyboard Edit · D-pad Navigate · ✕ Select · ○ Cancel
        </p>
      </section>
    );
  }

  if (interactionOpen) {
    return (
      <section className="cast interaction-menu">
        <small className="conversation-label">
          INTERACT
        </small>

        {[
          ...interactionOptions,
          'Like cast',
          'Unlike cast',
          'Recast',
          'Undo recast',
          'Reply',
          'Compose cast',
          'Delete cast',
          publishing.busy === 'follow'
            ? 'Confirming relationship…'
            : followInteractionLabel(followStatus)
        ]
          .map((option, i) => (
          <button
            key={i === 10 ? 'follow-character' : option}
            hidden={
              (i === 9 && !canDeleteTarget) ||
              (i === 10 && !followTarget)
            }
            className={
              i === interactionSelection
                ? 'interaction-option selected'
                : 'interaction-option'
            }
            disabled={
              (i === 9 && !canDeleteTarget) ||
              (i === 10 && !canFollowTarget) ||
              (i === 0 && !reactionTarget.current) ||
              (i === 1 && !conversationAvailable) ||
              (i >= 3 && (
                !interactionAuthorized ||
                (i !== 8 && !interactionTargetAuthorized) ||
                paused ||
                publishing.phase !== 'active' ||
                !publishing.connected ||
                !publishing.authorization ||
                !!publishing.busy ||
                (i !== 8 && !reactionTarget.current) ||
                (i === 8 && cartridge !== 'live')
              ))
            }
            onKeyDown={event => {
              if (event.repeat &&
                  (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault();
              }
            }}
            onClick={() => selectInteraction(i)}
          >
            <span>
              {i === interactionSelection ? '◆' : '◇'}
              {' '}{option}
            </span>

            {i === 1 && (
              <small>
                {conversationAvailable
                  ? `${conversation ? branchCount : replyCount} replies`
                  : 'Unavailable'}
              </small>
            )}
          </button>
        ))}

        <section className="reaction-feedback">
          <small>
            Target: #{reactionTarget.current?.fid}
            {' · '}
            {reactionTarget.current?.hash.slice(0, 12)}
          </small>

          <small>
            {interactionAuthorized
              ? `Acting as Hypersnap #${publishing.actor}`
              : publishing.phase === 'active'
                ? 'Reopen interaction to bind current authorization'
                : 'Enable publishing in Player Profile'}
          </small>

          {publishing.busy === 'follow' && (
            <small role="status">
              Confirming relationship on both Hypersnap nodes…
            </small>
          )}

          {publishing.busy === 'reaction' && (
            <small role="status">
              Confirming reaction…
            </small>
          )}

          {publishing.message && (
            <small role="status">{publishing.message}</small>
          )}
        </section>

        <p className="gamepad-hints">
          D-pad Navigate · ✕ Select · ○ Cancel
        </p>
      </section>
    );
  }

  if (conversation) {
    return (
      <>
        <div className="hud">
          <span>CONVERSATION · LEVEL {conversationPath.length + 1}</span>
          <span>
            {repliesLoading ? 'LOADING' :
              repliesError ? 'UNAVAILABLE' : 'REPLIES'}
          </span>
          <span>
            {reply ? replyIndex + 1 : 0}/{replies.length}
          </span>
        </div>

        <section className="conversation-parent">
          <small className="conversation-label">
            PARENT CAST
          </small>
          <Post
            key={`${conversation.network}:${conversation.hash}`}
            cast={conversation}
          />
        </section>

        {reply ? (
          <section className="conversation-tree">
            <div
              className="conversation-trunk"
              aria-hidden="true"
            />

            <div className="conversation-branches">
              {replies.map((item, i) => (
                <div
                  key={`${item.network}:${item.hash}`}
                  ref={i === replyIndex ? selectedBranch : null}
                  className={
                    i === replyIndex
                      ? 'conversation-branch selected'
                      : 'conversation-branch'
                  }
                >
                  <button
                    className="branch-select"
                    aria-pressed={i === replyIndex}
                    onClick={() => setReplyIndex(i)}
                  >
                    {i === replyIndex ? '◆' : '◇'}
                    {' '}REPLY {i + 1}
                  </button>

                  <Post cast={item} />
                </div>
              ))}
            </div>
          </section>
        ) : (
          <div className="empty conversation-empty">
            <small>CONVERSATION</small>
            <p>
              {repliesLoading
                ? 'Discovering replies…'
                : repliesError
                  ? 'Conversation unavailable.'
                  : 'No replies found.'}
            </p>
          </div>
        )}

        <div className="controls">
          <button
            disabled={replyIndex === 0}
            onClick={() => dispatch('previous')}
          >← Previous</button>

          <button onClick={() => dispatch('eject')}>
            Return
          </button>

          <button
            disabled={replyIndex + 1 >= replies.length}
            onClick={() => dispatch('next')}
          >Next →</button>
        </div>

        <button
          className="explore-conversation"
          disabled={!reply}
          onClick={() => dispatch('explore')}
        >
          {conversationPath.length >= 16
            ? 'Exploration depth limit'
            : branchPreview.status === 'loading'
              ? 'Discovering branch…'
              : branchPreview.status === 'error'
                ? 'Branch unavailable'
                : branchCount === 0
                  ? 'End of branch'
                  : !canDescend
                    ? 'Branch already visited'
                    : `✕ Explore branch · ${branchCount}${branchPreview.result?.truncated ? '+' : ''} ${branchCount === 1 ? 'reply' : 'replies'}`}
        </button>

        <p className="gamepad-hints">
          ↑ ↓ Scroll · ← → Select · ✕ Descend · ○ Return
        </p>
      </>
    );
  }

  return (
    <>
      <div className="hud">
        <span>{cartridge === 'live' ? 'LIVE WORLD' : cartridge.name}</span>
        <span>{history.loading
          ? 'LOADING HISTORY'
          : feed.status.toUpperCase()}</span>
        <span className="reader-position">
          {!initializing && unreadHashes.size > 0 && (
            <button
              className="newer-posts"
              onClick={() => dispatch('latest')}
            >
              △ {unreadHashes.size} new
            </button>
          )}
          <span>{cast ? index + 1 : 0}/{shown.length}</span>
        </span>
      </div>

      {cast ? (
        <Post key={cast.hash} cast={cast} />
      ) : (
        <div className="empty">
          {history.loading
            ? 'Loading cartridge history…'
            : history.failures > 0
              ? 'History unavailable. Waiting for live casts…'
              : feed.status === 'error'
                ? 'Network unavailable'
                : 'Waiting for matching casts…'}
        </div>
      )}

      <div className="controls">
        <button
          disabled={index === 0}
          onClick={() => dispatch('previous')}
        >← Newer</button>

        <button onClick={() => dispatch('eject')}>
          Return
        </button>

        <button
          disabled={index + 1 >= shown.length}
          onClick={() => dispatch('next')}
        >Older →</button>
      </div>

      <button
        className="explore-conversation"
        disabled={!cast && cartridge !== 'live'}
        onClick={() => dispatch('explore')}
      >
        {!cast && cartridge === 'live'
          ? '✕ Open actions'
          : replyPreview.status === 'loading'
          ? 'Discovering replies…'
          : replyPreview.status === 'error'
            ? 'Replies unavailable'
            : replyCount === 0
              ? 'No replies'
              : `✕ Explore conversation · ${replyCount}${replyPreview.result?.truncated ? '+' : ''} ${replyCount === 1 ? 'reply' : 'replies'}`}
      </button>
    </>
  );
}

function App() {
  const imageMode = useImageMode();
  const [includeLiveReplies, setIncludeLiveReplies] =
    useState(() => {
      try {
        return localStorage.getItem(
          'waystone:live-replies:v1'
        ) === 'on';
      } catch {
        return false;
      }
    });

  function toggleLiveReplies() {
    setIncludeLiveReplies(previous => !previous);
  }

  useEffect(() => {
    try {
      localStorage.setItem(
        'waystone:live-replies:v1',
        includeLiveReplies ? 'on' : 'off'
      );
    } catch {}
  }, [includeLiveReplies]);

  const [soundEnabled, setSoundEnabled] =
    useState(audioEnabled);

  const [audioOpen, setAudioOpen] = useState(false);
  const [audioSelection, setAudioSelection] = useState(0);
  const [soundPalette, setSoundPalette] =
    useState(getAudioPalette);
  const [musicOn, setMusicOn] = useState(isMusicEnabled);
  const [musicLevel, setMusicLevel] = useState(getMusicVolume);
  const [effectsLevel, setEffectsLevel] =
    useState(getEffectsVolume);

  function cycleVolume(value: number): number {
    return value >= 0.999
      ? 0
      : Math.min(1, Math.round(value * 10 + 1) / 10);
  }

  function selectAudioAction(i: number) {
    if (i === 0) {
      const current = AUDIO_PALETTES.findIndex(
        item => item.id === getAudioPalette().id
      );

      const next = AUDIO_PALETTES[
        (current + 1) % AUDIO_PALETTES.length
      ];

      setSoundPalette(setAudioPalette(next.id));
      void unlockAudio().then(() => playSound('enter'));
    } else if (i === 1) {
      const next = !isMusicEnabled();
      setMusicEnabled(next);
      setMusicOn(next);
      if (next) void unlockAudio();
    } else if (i === 2) {
      const next = cycleVolume(getMusicVolume());
      setMusicVolume(next);
      setMusicLevel(next);
    } else if (i === 3) {
      const next = !audioEnabled();
      setAudioEnabled(next);
      setSoundEnabled(next);

      if (next) {
        void unlockAudio().then(() => playSound('select'));
      }
    } else if (i === 4) {
      const next = cycleVolume(getEffectsVolume());
      setEffectsVolume(next);
      setEffectsLevel(next);
      playSound('select');
    } else if (i === 5) {
      setAudioOpen(false);
    }
  }

  useEffect(() => {
    const unlock = () => { void unlockAudio(); };

    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);

    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);
  const [started, setStarted] = useState(false);
  const [paused, setPaused] = useState(false);

  const [playerOpen, setPlayerOpen] = useState(false);
  const [activationGuard] =
    useState(() => new ActivationGuard());

  const [authAttempt, setAuthAttempt] =
    useState<ActivationAttempt | null>(null);

  const signingIn = authAttempt?.network ?? null;

  function beginSignIn(network: 'farcaster' | 'hypersnap') {
    setAuthAttempt(activationGuard.begin(network));
  }

  function cancelSignIn() {
    activationGuard.cancel();
    setAuthAttempt(null);
  }
  const [playerSessions, setPlayerSessions] =
    useState(() =>
      emptyPlayerSessions<FarcasterSession | HypersnapSession>()
    );

  const [publishingSelection, setPublishingSelection] =
    useState<PublishingSelection<
      FarcasterSession | HypersnapSession
    > | null>(null);

  const selectedPublishing =
    resolvePublishingSelection(
      publishingSelection,
      playerSessions
    );

  function choosePublishingNetwork(
    network: PublishingNetwork
  ): void {
    setPublishingSelection(previous => {
      const current = resolvePublishingSelection(
        previous, playerSessions
      );

      if (
        (current.kind === 'ready' ||
          current.kind === 'blocked') &&
        current.network === network
      ) {
        return previous;
      }

      return selectPublishingNetwork(
        playerSessions, network
      );
    });
  }

  // Keep the controller mounted even when its network
  // is not selected. Recovery must survive selection
  // changes, disconnects and expired sessions.
  const publishing = useReactionPublishing(
    selectedPublishing.kind === 'ready'
      ? selectedPublishing.session as HypersnapSession
      : undefined,
    paused && playerOpen && !signingIn,
    selectedPublishing.kind === 'ready'
      ? publishingSelection
      : null
  );

  const completeSignIn = useAuthCallback(
    (session: FarcasterSession | HypersnapSession) => {
      const now = Date.now();

      if (!activationGuard.consume(authAttempt, session, now)) {
        return;
      }

      setPlayerSessions(current =>
        connectPlayerSession(current, session, now)
      );
      setAuthAttempt(null);
    },
    [activationGuard, authAttempt]
  );

  useEffect(() => {
    const sessions = Object.values(playerSessions.accounts);

    if (!sessions.length) return;

    const expire = () => {
      const now = Date.now();
      setPlayerSessions(current =>
        expirePlayerSessions(current, now)
      );
    };

    expire();

    const nextExpiry = Math.min(
      ...sessions.map(session => session.expiresAt)
    );

    const timer = setTimeout(
      expire,
      Math.max(0, nextExpiry - Date.now())
    );

    window.addEventListener('focus', expire);
    document.addEventListener('visibilitychange', expire);

    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', expire);
      document.removeEventListener('visibilitychange', expire);
    };
  }, [playerSessions]);

  function playerBack() {
    if (signingIn) cancelSignIn();
    else setPlayerOpen(false);
  }

  function authControls(): HTMLElement[] {
    return Array.from(
      pauseMenu.current?.querySelectorAll<HTMLElement>(
        '.player-profile button:not(:disabled), ' +
        '.player-profile a[href]'
      ) ?? []
    );
  }

  function moveAuthSelection(direction: number) {
    const controls = authControls();
    if (!controls.length) return;

    const current = controls.findIndex(
      control => control === document.activeElement
    );

    const next = current < 0
      ? (direction > 0 ? 0 : controls.length - 1)
      : Math.max(
          0,
          Math.min(controls.length - 1, current + direction)
        );

    controls[next]?.focus();
  }

  function selectPlayerAction() {
    const controls = authControls();

    const focused = controls.find(
      control => control === document.activeElement
    );

    const primary = controls.find(
      control => control.hasAttribute('data-auth-primary')
    );

    (focused ?? primary ?? controls[0])?.click();
  }

  const [controlsOpen, setControlsOpen] = useState(false);
  const [pauseSelection, setPauseSelection] = useState(0);
  const [theme, setTheme] = useState(loadTheme);
  const [appearance, setAppearance] = useState(false);
  const [themeSelection, setThemeSelection] = useState(0);
  const [themeError, setThemeError] = useState('');
  const [customThemes, setCustomThemes] =
    useState(loadCustomThemes);
  const [themeMode, setThemeMode] =
    useState<'list' | 'import' | 'remove'>('list');
  const [themeInput, setThemeInput] = useState('');

  const themes = [...BUILTIN_THEMES, ...customThemes];
  const canRemoveTheme = customThemes.some(
    item => item.id === theme.id
  ) && !isBuiltinTheme(theme.id);

  const themeMax = themes.length + (canRemoveTheme ? 2 : 1);

  function appearanceBack() {
    setThemeError('');
    if (themeMode !== 'list') {
      setThemeMode('list');
    } else {
      setAppearance(false);
    }
  }

  function importCustom() {
    try {
      const next = addCustomTheme(customThemes, themeInput);
      saveCustomThemes(next);
      setCustomThemes(next);
      setThemeSelection(BUILTIN_THEMES.length + next.length - 1);
      setThemeMode('list');
      setThemeInput('');
      setThemeError('');
    } catch (e) {
      setThemeError(e instanceof Error ? e.message : String(e));
    }
  }

  function deleteActiveTheme() {
    if (!canRemoveTheme) return;

    try {
      const next = removeCustomTheme(customThemes, theme.id);
      const fallback = BUILTIN_THEMES[0];

      saveTheme(fallback);
      applyTheme(fallback);
      setTheme(fallback);

      saveCustomThemes(next);
      setCustomThemes(next);
      setThemeSelection(0);
      setThemeMode('list');
      setThemeError('');
    } catch (e) {
      setThemeMode('list');
      setThemeSelection(0);
      setThemeError(e instanceof Error ? e.message : String(e));
    }
  }

  function selectThemeAction(i: number) {
    if (themeMode === 'import') {
      if (themeInput.trim()) importCustom();
      return;
    }

    if (themeMode === 'remove') {
      deleteActiveTheme();
      return;
    }

    setThemeError('');

    if (i < themes.length) {
      selectTheme(themes[i]);
    } else if (i === themes.length) {
      setThemeMode('import');
    } else if (i === themes.length + 1) {
      exportTheme(theme);
    } else if (i === themes.length + 2 && canRemoveTheme) {
      setThemeMode('remove');
    }
  }

  function openAppearance() {
    setThemeMode('list');
    setThemeSelection(Math.max(
      0, themes.findIndex(t => t.id === theme.id)
    ));
    setThemeError('');
    setAppearance(true);
  }

  function selectTheme(value: Theme) {
    try {
      saveTheme(value);
      applyTheme(value);
      setTheme(value);
      setThemeError('');
    } catch (e) {
      setThemeError(
        e instanceof Error ? e.message : String(e)
      );
    }
  }
  const [fullscreen, setFullscreen] =
    useState(!!document.fullscreenElement);
  const [fullscreenError, setFullscreenError] = useState('');
  const pauseMenu = useRef<HTMLDialogElement>(null);
  const [library, setLibrary] = useState(loadLibrary);
  const [active, setActive] =
    useState<Cartridge | 'live' | null>(null);

  const [personalWorldNavigation, setPersonalWorldNavigation] =
    useState<WorldNavigation | null>(null);

  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState(0);
  const [exchange, setExchange] = useState(false);
  const [exchangeIndex, setExchangeIndex] = useState(0);
  const [catalog] = useState(getExchangeCatalog);

  const [tavernOpen, setTavernOpen] = useState(false);
  const tavernReturnFocus = useRef(false);

  useLayoutEffect(() => {
    if (tavernOpen || !tavernReturnFocus.current) return;

    tavernReturnFocus.current = false;

    document.querySelector<HTMLButtonElement>(
      '[data-atlas-tavern]'
    )?.focus({ preventScroll: true });
  }, [tavernOpen]);

  const exchangeSelected = selection === library.length + 1;
  const tavernSelected = selection === library.length + 2;
  const offeredCartridge = catalog[exchangeIndex];

  const installedCartridge = offeredCartridge
    ? findDuplicateCartridge(library, offeredCartridge)
    : undefined;
  const [inventory, setInventory] = useState(false);
  const [inventorySelection, setInventorySelection] = useState(0);
  const [removeSelection, setRemoveSelection] = useState(1);
  const [inventoryMode, setInventoryMode] =
    useState<'menu' | 'import' | 'remove' | 'details'>('menu');

  const selectedCartridge = library[selection - 1];

  function openExchange() {
    setExchangeIndex(0);
    setError('');
    setExchange(true);
  }

  function closeExchange() {
    setError('');
    setExchange(false);
  }

  function enterAtlasSelection() {
    if (tavernSelected) {
      setTavernOpen(true);
      return;
    }

    if (exchangeSelected) {
      openExchange();
      return;
    }

    setActive(
      selection === 0
        ? 'live'
        : library[selection - 1] ?? null
    );
  }

  function installExchangeCartridge() {
    if (!offeredCartridge || busy) return;

    try {
      const result = installCatalogCartridge(
        library, offeredCartridge
      );

      setLibrary(result.library);
      setSelection(result.selection);
      closeExchange();

      if (result.alreadyInstalled) {
        setActive(result.cartridge);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  function openInventory() {
    setInventorySelection(0);
    setInventoryMode('menu');
    setError('');
    setInventory(true);
  }

  function inventoryBack() {
    if (busy) return;
    setError('');

    if (inventoryMode !== 'menu') {
      setInventoryMode('menu');
    } else {
      setInventory(false);
    }
  }

  function removeCartridge() {
    if (!selectedCartridge || busy) return;

    try {
      const next = library.filter((_, i) => i !== selection - 1);
      saveLibrary(next);
      setLibrary(next);
      setSelection(Math.min(selection, next.length));
      setInventorySelection(0);
      setInventoryMode('menu');
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  function selectInventoryAction(i: number) {
    if (busy) return;
    setError('');

    if (i === 0) {
      setInventoryMode('import');
    } else if (i === 1 && selectedCartridge) {
      exportCartridge(selectedCartridge);
    } else if (i === 3 && selectedCartridge) {
      setInventoryMode('details');
    } else if (i === 2 && selectedCartridge) {
      setRemoveSelection(1);
      setInventoryMode('remove');
    }
  }
  const controller = useRef<
    ((action: InputAction) => void) | null
  >(null);

  useEffect(() => {
    const dialog = pauseMenu.current;
    if (!dialog) return;

    if (paused && !dialog.open) dialog.showModal();
    else if (!paused && dialog.open) dialog.close();
  }, [paused]);

  useEffect(() => {
    const update = () =>
      setFullscreen(!!document.fullscreenElement);

    document.addEventListener('fullscreenchange', update);
    return () =>
      document.removeEventListener('fullscreenchange', update);
  }, []);

  function openPause() {
    setTavernOpen(false);
    if (busy) return;
    setPlayerOpen(false);
    cancelSignIn();
    setControlsOpen(false);
    setPauseSelection(0);
    setAudioOpen(false);
    setAppearance(false);
    setFullscreenError('');
    setPaused(true);
  }

  async function toggleFullscreen() {
    setFullscreenError('');
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      setFullscreenError(
        'Select fullscreen using your mouse or keyboard.'
      );
    }
  }

  function selectPauseAction(i: number) {
    if (i === 9) {
      setPlayerOpen(true);
      cancelSignIn();
      return;
    }

    if (i === 8) {
      setImageMode(
        imageMode === 'automatic'
          ? 'manual'
          : 'automatic'
      );
      return;
    }

    if (i === 7) {
      setControlsOpen(true);
      return;
    }

    if (i === 6) {
      toggleLiveReplies();
      return;
    }

    if (i === 5) {
      setAudioSelection(0);
      setAudioOpen(true);
      return;
    }

    if (i === 0) {
      setPaused(false);
    } else if (i === 1) {
      void toggleFullscreen();
    } else if (i === 2) {
      openAppearance();
    } else if (i === 3 || i === 4) {
      setActive(null);
      setExchange(false);
      setInventory(false);
      setInventoryMode('menu');
      setPaused(false);
      if (i === 4) setStarted(false);
    }
  }

  function tavernControls(): HTMLElement[] {
    return Array.from(
      document.querySelectorAll<HTMLElement>(
        '.tavern-screen button:not(:disabled), ' +
        '.tavern-screen a[href]'
      )
    );
  }

  function handleTavernAction(action: GamepadAction) {
    const controls = tavernControls();

    if (action === 'back') {
      document.querySelector<HTMLElement>(
        '.tavern-screen [data-tavern-back]'
      )?.click();
      return;
    }

    if (action === 'select') {
      const focused = controls.find(
        control => control === document.activeElement
      );

      // No implicit authorization on fallback selection.
      const fallback = controls.find(control =>
        control.hasAttribute('data-tavern-back')
      );

      (focused ?? fallback)?.click();
      return;
    }

    if (
      action === 'next' ||
      action === 'previous'
    ) {
      const current = controls.indexOf(
        document.activeElement as HTMLElement
      );

      const direction = action === 'next' ? 1 : -1;

      const next = current < 0
        ? (direction > 0 ? 0 : controls.length - 1)
        : Math.max(
            0,
            Math.min(
              controls.length - 1,
              current + direction
            )
          );

      controls[next]?.focus();
    }
  }

  function handleGamepad(action: GamepadAction) {
    if (
      action === 'next' ||
      action === 'previous'
    ) {
      playSound('navigate');
    } else if (action === 'back') {
      playSound('back');
    } else if (action === 'start') {
      playSound('pause');
    } else if (
      action === 'select' &&
      started && !paused && !active && !inventory && !busy
    ) {
      playSound('enter');
    } else {
      playSound('select');
    }

    if (!started) {
      if (action === 'select' || action === 'start') {
        setStarted(true);
      }
      return;
    }
    if (paused) {
      if (playerOpen) {
        if (action === 'start') {
          cancelSignIn();
          setPlayerOpen(false);
          setPaused(false);
        } else if (action === 'back') {
          playerBack();
        } else if (
          action === 'next' || action === 'previous'
        ) {
          moveAuthSelection(action === 'next' ? 1 : -1);
        } else if (action === 'select') {
          selectPlayerAction();
        }
        return;
      }

      if (controlsOpen) {
        if (action === 'start') {
          setControlsOpen(false);
          setPaused(false);
        } else if (
          action === 'back' || action === 'select'
        ) {
          setControlsOpen(false);
        }
        return;
      }

      if (audioOpen) {
        if (action === 'start') {
          setAudioOpen(false);
          setPaused(false);
        } else if (action === 'back') {
          setAudioOpen(false);
        } else if (action === 'next') {
          setAudioSelection(i => Math.min(5, i + 1));
        } else if (action === 'previous') {
          setAudioSelection(i => Math.max(0, i - 1));
        } else if (action === 'select') {
          selectAudioAction(audioSelection);
        }
        return;
      }

      if (appearance) {
        if (action === 'start') {
          setAppearance(false);
          setPaused(false);
        } else if (action === 'back') {
          appearanceBack();
        } else if (
          action === 'next' && themeMode === 'list'
        ) {
          setThemeSelection(i => Math.min(themeMax, i + 1));
        } else if (
          action === 'previous' && themeMode === 'list'
        ) {
          setThemeSelection(i => Math.max(0, i - 1));
        } else if (action === 'select') {
          selectThemeAction(themeSelection);
        }
        return;
      }

      if (action === 'start' || action === 'back') {
        setPaused(false);
      } else if (action === 'next') {
        setPauseSelection(i => Math.min(9, i + 1));
      } else if (action === 'previous') {
        setPauseSelection(i => Math.max(0, i - 1));
      } else if (action === 'select') {
        selectPauseAction(pauseSelection);
      }
      return;
    }

    if (action === 'start') {
      openPause();
      return;
    }

    if (tavernOpen) {
      handleTavernAction(action);
      return;
    }

    if (active) {
      if (action === 'back') {
        controller.current?.('eject');
      } else if (action === 'select') {
        controller.current?.('explore');
      } else if (action === 'inventory') {
        controller.current?.('latest');
      } else if (
        action === 'next' || action === 'previous'
      ) {
        controller.current?.(action);
      }
      return;
    }

    if (busy) return;

    if (exchange) {
      if (action === 'back' || action === 'inventory') {
        closeExchange();
      } else if (action === 'next') {
        setExchangeIndex(i =>
          Math.min(catalog.length - 1, i + 1)
        );
      } else if (action === 'previous') {
        setExchangeIndex(i => Math.max(0, i - 1));
      } else if (action === 'select') {
        installExchangeCartridge();
      }
      return;
    }

    if (inventory) {
      if (action === 'back' || action === 'inventory') {
        inventoryBack();
        return;
      }

      if (inventoryMode === 'import') {
        if (action === 'select' && input.trim()) void add();
        return;
      }

      if (inventoryMode === 'remove') {
        if (action === 'next') {
          setRemoveSelection(1);
        } else if (action === 'previous') {
          setRemoveSelection(0);
        } else if (action === 'select') {
          if (removeSelection === 0) removeCartridge();
          else inventoryBack();
        }
        return;
      }

      if (inventoryMode === 'details') {
        if (action === 'select') inventoryBack();
        return;
      }

      const max = selectedCartridge ? 3 : 0;

      if (action === 'next') {
        setInventorySelection(i => Math.min(max, i + 1));
      } else if (action === 'previous') {
        setInventorySelection(i => Math.max(0, i - 1));
      } else if (action === 'select') {
        selectInventoryAction(inventorySelection);
      }
      return;
    }

    if (action === 'inventory') {
      openInventory();
      return;
    }

    if (action === 'back') {
      setStarted(false);
      return;
    }

    if (action === 'next') {
      setSelection(i => Math.min(library.length + 2, i + 1));
    } else if (action === 'previous') {
      setSelection(i => Math.max(0, i - 1));
    } else if (action === 'select') {
      enterAtlasSelection();
    }
  }

  const multiplayerNavigation = useMemo<WorldNavigation>(() => {
    if (!started) return { kind: 'title' };
    if (tavernOpen) return { kind: 'tavern' };
    if (paused) return { kind: 'menu' };
    if (inventory) return { kind: 'inventory' };
    if (exchange) return { kind: 'exchange' };

    if (active) {
      if (personalWorldNavigation) {
        return personalWorldNavigation;
      }

      return active === 'live'
        ? { kind: 'live' }
        : {
            kind: 'cartridge',
            cartridge: active
          };
    }

    return { kind: 'atlas' };
  }, [
    started,
    tavernOpen,
    paused,
    inventory,
    exchange,
    active,
    personalWorldNavigation
  ]);

  const connected = useGamepad(
    handleGamepad,
    !active && !inventory && !paused,
    delta => {
      if (!started || !active || inventory || paused || busy) {
        return false;
      }

      return scrollReader(delta);
    }
  );


  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.repeat || event.defaultPrevented) return;

      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) ||
          target.isContentEditable
        )
      ) return;

      if (tavernOpen && !paused) {
        if (event.key === 'Escape') {
          event.preventDefault();
          handleTavernAction('back');
        } else if (event.key.toLowerCase() === 'm') {
          event.preventDefault();
          openPause();
        } else if (event.key.startsWith('Arrow')) {
          event.preventDefault();
          handleTavernAction(
            event.key === 'ArrowDown' ||
            event.key === 'ArrowRight'
              ? 'next' : 'previous'
          );
        } else if (event.key === 'Enter') {
          const focusedControl =
            target instanceof HTMLElement &&
            tavernControls().includes(target);

          if (!focusedControl) {
            event.preventDefault();
            handleTavernAction('select');
          }
        }
        return;
      }

      if (paused && playerOpen) {
        if (event.key === 'Escape') {
          event.preventDefault();
          playerBack();
        } else if (event.key.toLowerCase() === 'm') {
          event.preventDefault();
          cancelSignIn();
          setPlayerOpen(false);
          setPaused(false);
        } else if (event.key.startsWith('Arrow')) {
          event.preventDefault();
          moveAuthSelection(
            event.key === 'ArrowDown' ||
            event.key === 'ArrowRight' ? 1 : -1
          );
        } else if (
          event.key === 'Enter' &&
          !(target instanceof HTMLAnchorElement)
        ) {
          if (!(target instanceof HTMLButtonElement)) {
            event.preventDefault();
            selectPlayerAction();
          }
        }
        return;
      }

      if (paused && controlsOpen) {
        if (event.key.toLowerCase() === 'm') {
          event.preventDefault();
          setControlsOpen(false);
          setPaused(false);
        } else if (
          event.key === 'Escape' ||
          event.key === 'Enter'
        ) {
          event.preventDefault();
          setControlsOpen(false);
        }
        return;
      }

      if (paused && audioOpen) {
        if (event.key === 'Escape') {
          event.preventDefault();
          setAudioOpen(false);
        } else if (event.key.toLowerCase() === 'm') {
          event.preventDefault();
          setAudioOpen(false);
          setPaused(false);
        } else if (event.key.startsWith('Arrow')) {
          event.preventDefault();
          handleGamepad(
            event.key === 'ArrowDown' ||
            event.key === 'ArrowRight'
              ? 'next' : 'previous'
          );
        } else if (event.key === 'Enter') {
          event.preventDefault();
          selectAudioAction(audioSelection);
        }
        return;
      }

      if (paused && appearance) {
        if (event.key.toLowerCase() === 'm') {
          event.preventDefault();
          setAppearance(false);
          setPaused(false);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          appearanceBack();
        } else if (event.key.startsWith('Arrow')) {
          event.preventDefault();
          handleGamepad(
            event.key === 'ArrowDown' ||
            event.key === 'ArrowRight'
              ? 'next' : 'previous'
          );
        } else if (event.key === 'Enter') {
          event.preventDefault();
          selectThemeAction(themeSelection);
        }
        return;
      }

      if (paused) {
        if (event.key === 'Escape' ||
            event.key.toLowerCase() === 'm') {
          event.preventDefault();
          setPaused(false);
        } else if (event.key.startsWith('Arrow')) {
          event.preventDefault();
          handleGamepad(
            event.key === 'ArrowDown' ||
            event.key === 'ArrowRight'
              ? 'next' : 'previous'
          );
        } else if (event.key === 'Enter') {
          event.preventDefault();
          selectPauseAction(pauseSelection);
        }
        return;
      }

      if (started && !busy &&
          event.key.toLowerCase() === 'm') {
        event.preventDefault();
        openPause();
        return;
      }

      if (exchange && !busy) {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeExchange();
        } else if (event.key.startsWith('Arrow')) {
          event.preventDefault();
          handleGamepad(
            event.key === 'ArrowRight' ||
            event.key === 'ArrowDown'
              ? 'next' : 'previous'
          );
        } else if (
          event.key === 'Enter' &&
          !(target instanceof HTMLButtonElement) &&
          !(target instanceof HTMLAnchorElement)
        ) {
          event.preventDefault();
          installExchangeCartridge();
        }
        return;
      }

      if (!started && event.key === 'Enter') {
        event.preventDefault();
        setStarted(true);
      } else if (
        started && !active && !busy && event.key === 'Escape'
      ) {
        event.preventDefault();
        if (inventory) inventoryBack();
        else setStarted(false);
      } else if (
        started && !active && !busy &&
        event.key.toLowerCase() === 'i'
      ) {
        event.preventDefault();
        if (inventory) inventoryBack();
        else openInventory();
      } else if (
        started && !active && !inventory && !busy &&
        event.key.startsWith('Arrow')
      ) {
        event.preventDefault();
        handleGamepad(
          event.key === 'ArrowDown' ||
          event.key === 'ArrowRight'
            ? 'next' : 'previous'
        );
      } else if (
        started && !active && !inventory && !busy &&
        event.key === 'Enter' &&
        !(target instanceof HTMLButtonElement) &&
        !(target instanceof HTMLAnchorElement)
      ) {
        event.preventDefault();
        handleGamepad('select');
      } else if (
        inventory &&
        (inventoryMode === 'menu' || inventoryMode === 'remove') &&
        !busy && event.key.startsWith('Arrow')
      ) {
        event.preventDefault();
        handleGamepad(
          event.key === 'ArrowDown' || event.key === 'ArrowRight'
            ? 'next' : 'previous'
        );
      } else if (
        inventory && !busy && event.key === 'Enter' &&
        !(target instanceof HTMLButtonElement)
      ) {
        event.preventDefault();
        handleGamepad('select');
      }
    }

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tavernOpen,
    started, active, busy, inventory, inventoryMode,
    inventorySelection, removeSelection, selection, library, input,
    exchange, exchangeIndex, catalog,
    paused, pauseSelection, appearance, themeSelection,
    controlsOpen,
    playerOpen, signingIn, playerSessions,
    audioOpen, audioSelection,
    themeMode, themeInput, customThemes, theme
  ]);

  const importLock = useRef(false);

  async function add(file?: File) {
    if (importLock.current) return;
    importLock.current = true;
    setBusy(true);
    setError('');

    try {
      const cartridge = file
        ? await importCartridgeFile(file)
        : await importCartridge(input);
      const duplicate = findDuplicateCartridge(
        library, cartridge
      );

      if (duplicate) {
        throw new Error(
          `This world already exists as "${duplicate.name}"`
        );
      }

      const next = [...library, cartridge];

      saveLibrary(next);
      setLibrary(next);
      setSelection(next.length);
      setInventorySelection(0);
      setInventoryMode('menu');
      setInput('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      importLock.current = false;
      setBusy(false);
    }
  }

  if (!started) {
    return (
      <main className="title-screen">
        <div className="title-content">
          <TitleLandscape />

          <h1>WAYSTONE</h1>
          <p>A playable interface for the social web.</p>

          <button
            className="start-button"
            onClick={() => setStarted(true)}
          >
            Press Start
          </button>

          <small>
            {connected ? 'Cross / Options / Enter' : 'Enter'}
          </small>
        </div>

        <div className="title-status">
          {connected ? 'Controller connected' : 'Keyboard / Mouse'}
        </div>
      </main>
    );
  }

  return (
    <main className="console">
      <header>
        <h1>WAYSTONE</h1>
        <span className="controller-status">
          {connected ? '● CONTROLLER' : '○ KEYBOARD'} · V0.6
        </span>
        <button
          className="pause-open"
          disabled={busy}
          onClick={openPause}
        >Menu {connected ? '· Options' : '· M'}</button>
      </header>

      {active ? (
        <Reader
          onWorldNavigation={
            import.meta.env.DEV
              ? setPersonalWorldNavigation
              : undefined
          }
          publishing={publishing}
          includeLiveReplies={includeLiveReplies}
          cartridge={active}
          onEject={() => setActive(null)}
          controller={controller}
          paused={paused}
        />
      ) : tavernOpen ? (
        <Tavern
          accounts={playerSessions.accounts}
          onReturn={() => {
            tavernReturnFocus.current = true;
            setTavernOpen(false);
          }}
          authorizeWalletConnect={async (request, onUri) => {
            const { authorizeTavernWithWalletConnect } =
              await import('./auth/walletConnect');

            return authorizeTavernWithWalletConnect(
              request, onUri
            );
          }}
        />
      ) : exchange ? (
        <CartridgeExchange
          catalog={catalog}
          index={exchangeIndex}
          installed={!!installedCartridge}
          onPrevious={() =>
            setExchangeIndex(i => Math.max(0, i - 1))
          }
          onNext={() =>
            setExchangeIndex(i =>
              Math.min(catalog.length - 1, i + 1)
            )
          }
          onInstall={installExchangeCartridge}
          onReturn={closeExchange}
          error={error}
        />
      ) : inventory ? (
        <section className="library inventory">
          <div className="atlas-heading">
            <h2>INVENTORY</h2>
            <button disabled={busy} onClick={inventoryBack}>
              Back
            </button>
          </div>

          <p className="inventory-world">
            Selected world: {selectedCartridge?.name ?? 'Live World'}
          </p>

          {inventoryMode === 'menu' && (
            <div className="inventory-menu">
              {['Import cartridge', 'Export cartridge',
                'Remove cartridge', 'Inspect cartridge'].map((name, i) => (
                <button
                  key={name}
                  disabled={i > 0 && !selectedCartridge}
                  className={
                    'inventory-item' +
                    (inventorySelection === i ? ' selected' : '')
                  }
                  onFocus={() => setInventorySelection(i)}
                  onClick={() => selectInventoryAction(i)}
                >
                  {inventorySelection === i ? '▸ ' : '　'}
                  {name}
                </button>
              ))}
            </div>
          )}

          {inventoryMode === 'import' && (
            <>
              <h2>IMPORT CARTRIDGE</h2>
              <textarea
                value={input}
                disabled={busy}
                onChange={e => setInput(e.target.value)}
                placeholder="Paste a cartridge link or JSON"
              />
              <button
                disabled={busy || !input.trim()}
                onClick={() => void add()}
              >
                {busy ? 'Importing…' : 'Import cartridge'}
              </button>

              <label className="cartridge-file-picker">
                <span>Or load a cartridge file</span>
                <input
                  type="file"
                  accept=".json,application/json"
                  disabled={busy}
                  onChange={event => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (file) void add(file);
                  }}
                />
              </label>
            </>
          )}

          {inventoryMode === 'details' && selectedCartridge && (
            <section className="cartridge-details">
              <h2>CARTRIDGE DETAILS</h2>

              <CartridgeArt
                identity={JSON.stringify([
                  selectedCartridge.name,
                  selectedCartridge.network,
                  selectedCartridge.accounts,
                   selectedCartridge.id
                ])}
              />

              <h3>
                {selectedCartridge.emoji}{' '}
                {selectedCartridge.name}
              </h3>

              {cartridgeCurator(selectedCartridge) && (
                <small>
                  By {cartridgeCurator(selectedCartridge)} (unverified)
                </small>
              )}

              <p className="details-description">
                {selectedCartridge.description ||
                  'No description provided.'}
              </p>

              <dl>
                <dt>Inhabitants</dt>
                <dd>{selectedCartridge.accounts.length}</dd>

                <dt>Replies</dt>
                <dd>
                  {selectedCartridge.hideReplies
                    ? 'Hidden' : 'Included'}
                </dd>

                <dt>Format</dt>
                <dd>Caster-list v{selectedCartridge.version}</dd>

                <dt>Publisher</dt>
                <dd>Unverified</dd>

                <dt>Storage</dt>
                <dd>Local library</dd>

                {selectedCartridge.homepage && (
                  <>
                    <dt>Homepage</dt>
                    <dd>{selectedCartridge.homepage}</dd>
                  </>
                )}
              </dl>

              <button onClick={inventoryBack}>
                Return to inventory
              </button>
            </section>
          )}

          {inventoryMode === 'remove' && (
            <div className="inventory-confirm">
              <h2>REMOVE CARTRIDGE?</h2>
              <p>
                Remove {selectedCartridge?.name} from your library?
              </p>
              <small>
                This only removes the local cartridge.
              </small>
              <div className="inventory-menu">
                <button
                  className={'inventory-item' +
                    (removeSelection === 0 ? ' selected' : '')}
                  onFocus={() => setRemoveSelection(0)}
                  onClick={removeCartridge}
                >
                  {removeSelection === 0 ? '\u25b8 ' : '\u3000'}
                  Confirm removal
                </button>
                <button
                  className={'inventory-item' +
                    (removeSelection === 1 ? ' selected' : '')}
                  onFocus={() => setRemoveSelection(1)}
                  onClick={inventoryBack}
                >
                  {removeSelection === 1 ? '\u25b8 ' : '\u3000'}
                  Cancel
                </button>
              </div>
            </div>
          )}

          {error && <p role="alert">{error}</p>}
        </section>
      ) : (
        <section className="library">
          <div className="atlas-heading">
            <h2>CHOOSE YOUR PATH</h2>
            <button
              disabled={busy}
              onClick={() => setStarted(false)}
            >Back</button>
          </div>

          <div className="atlas-position">
            <span>THE ATLAS</span>
            <span>{selection + 1} / {library.length + 3}</span>
          </div>

          <div className="atlas-carousel">
            <button
              className="atlas-arrow"
              aria-label="Previous cartridge"
              disabled={selection === 0}
              onClick={() =>
                setSelection(i => Math.max(0, i - 1))
              }
            >‹</button>

            <button
              className="atlas-cartridge"
              data-atlas-tavern={
                tavernSelected ? '' : undefined
              }
              onClick={enterAtlasSelection}
            >
              <CartridgeArt
                identity={tavernSelected
                  ? 'waystone:tavern'
                  : exchangeSelected
                  ? 'waystone:exchange'
                  : selection === 0
                  ? 'waystone:live'
                  : JSON.stringify([
                      library[selection - 1]?.name,
                      library[selection - 1]?.network,
                      library[selection - 1]?.accounts,
                      library[selection - 1]?.id
                    ])}
              />

              <strong>
                {tavernSelected
                  ? 'The Tavern'
                  : exchangeSelected
                  ? 'Cartridge Exchange'
                  : selection === 0
                  ? 'Live World'
                  : library[selection - 1]?.name}
              </strong>

              <small>
                {tavernSelected
                  ? 'Meet fellow travelers'
                  : exchangeSelected
                  ? 'Discover community worlds'
                  : selection === 0
                  ? 'Explore the social web'
                  : `${library[selection - 1]?.accounts.length ?? 0} accounts`}
              </small>

              {selection > 0 && selectedCartridge && (
                <div className="cartridge-metadata">
                  {selectedCartridge.emoji && (
                    <span className="cartridge-emblem">
                      {selectedCartridge.emoji}
                    </span>
                  )}

                  {cartridgeCurator(selectedCartridge) && (
                    <small>
                      By {cartridgeCurator(selectedCartridge)}
                    </small>
                  )}

                  {selectedCartridge.description && (
                    <span className="cartridge-description">
                      {selectedCartridge.description}
                    </span>
                  )}
                </div>
              )}

              <span className="atlas-enter">
                {tavernSelected
                  ? 'Enter Tavern'
                  : exchangeSelected
                    ? 'Browse cartridges'
                    : 'Enter world'}
              </span>
            </button>

            <button
              className="atlas-arrow"
              aria-label="Next cartridge"
              disabled={selection >= library.length + 2}
              onClick={() =>
                setSelection(i =>
                  Math.min(library.length + 2, i + 1)
                )
              }
            >›</button>
          </div>

          <div className="atlas-dots">
            {Array.from({ length: library.length + 3 }, (_, i) => (
              <button
                key={i}
                className={
                  'atlas-dot' + (selection === i ? ' selected' : '')
                }
                aria-label={i === library.length + 2
                  ? 'Select Tavern'
                  : i === library.length + 1
                  ? 'Select Cartridge Exchange'
                  : `Select cartridge ${i + 1}`}
                aria-current={selection === i ? 'true' : undefined}
                onClick={() => setSelection(i)}
              />
            ))}
          </div>

          <button
            className="inventory-open"
            onClick={openInventory}
          >
            {connected ? '△' : 'I'} Inventory
          </button>
        </section>
      )}

      {import.meta.env.DEV && ExperimentalLivingAtlas && (
        <Suspense fallback={null}>
          <ExperimentalLivingAtlas
            accounts={playerSessions.accounts}
            navigation={multiplayerNavigation}
            canJoin={
              multiplayerNavigation.kind === 'atlas'
            }
          />
        </Suspense>
      )}

      {connected && (
        <div className="gamepad-hints">
          {active
            ? 'L1 Newer · R1 Older · △ Latest · ○ Return'
            : inventory
              ? inventoryMode === 'remove'
                ? 'D-PAD Navigate / Cross Select / Circle Cancel'
                : inventoryMode === 'import'
                  ? '✕ Import · ○ Back'
                  : 'D-PAD Navigate · ✕ Select · ○ Back'
              : exchange
                ? 'D-PAD Browse · ✕ Select · ○ Back'
                : tavernOpen
                  ? 'D-PAD Navigate · ✕ Select · ○ Return'
                  : 'D-PAD Navigate · ✕ Enter · △ Inventory · ○ Back'}
        </div>
      )}

      {!connected && (
        <div className="gamepad-hints">
          {active
            ? 'Arrow keys · Enter Interact · Home Latest · Esc Return'
            : inventory
              ? 'Arrow keys · Enter Select · Esc Back'
              : exchange
                ? 'Arrow keys · Enter Select · Esc Back'
                : tavernOpen
                  ? 'Arrow keys · Enter Select · Esc Return'
                  : 'Arrow keys · Enter World · I Inventory · Esc Back'}
          {' · M Menu'}
        </div>
      )}

      <footer>
        Find your people. Choose your path.
      </footer>

      <dialog
        ref={pauseMenu}
        className="pause-menu"
        aria-labelledby="pause-heading"
        onCancel={event => {
          event.preventDefault();
          if (playerOpen) playerBack();
          else if (controlsOpen) setControlsOpen(false);
          else if (audioOpen) setAudioOpen(false);
          else if (appearance) appearanceBack();
          else setPaused(false);
        }}
      >
        <h2 id="pause-heading">
          {playerOpen ? 'Player Profile' : controlsOpen ? 'Controls' :
            audioOpen ? 'Audio' :
            appearance ? 'Appearance' : 'Menu'}
        </h2>

        {playerOpen ? (
          <section className="player-profile">
            {signingIn === 'hypersnap' ? (
              <HypersnapSignIn
                audience={new URL(
                  import.meta.env.BASE_URL,
                  window.location.origin
                ).href}
                onComplete={completeSignIn}
              />
            ) : signingIn === 'farcaster' ? (
              <FarcasterSignIn
                audience={new URL(
                  import.meta.env.BASE_URL,
                  window.location.origin
                ).href}
                onComplete={completeSignIn}
              />
            ) : (
              <>
                <h3>
                  {playerSessions.primary
                    ? 'Connected identities'
                    : 'Guest player'}
                </h3>

                {(['farcaster', 'hypersnap'] as const).map(
                  network => {
                    const session =
                      playerSessions.accounts[network];

                    const label = network === 'farcaster'
                      ? 'Farcaster' : 'Hypersnap';

                    const primary =
                      playerSessions.primary === network;

                    return (
                      <section
                        key={network}
                        className="player-identity"
                      >
                        <h3>{label}</h3>

                        {session ? (
                          <>
                            <p>
                              #{session.identity.fid}
                              {' · '}
                              {primary ? 'Primary' : 'Secondary'}
                            </p>

                            <small>
                              {network === 'hypersnap'
                                ? 'Wallet verified · Node-attested account'
                                : 'Farcaster authenticated'}
                            </small>

                            {!primary && (
                              <button
                                className="pause-item"
                                onClick={() => {
                                  const now = Date.now();

                                  setPlayerSessions(current => {
                                    const active =
                                      expirePlayerSessions(current, now);

                                    return active.accounts[network]
                                      ? setPrimaryIdentity(
                                          active, network, now
                                        )
                                      : active;
                                  });
                                }}
                              >
                                Set as primary
                              </button>
                            )}

                            <button
                              className="pause-item"
                              onClick={() => {
                                const now = Date.now();

                                setPlayerSessions(current =>
                                  disconnectPlayerSession(
                                    current, network, now
                                  )
                                );
                              }}
                            >
                              Sign out of {label}
                            </button>
                          </>
                        ) : (
                          <>
                            <small>Not connected</small>

                            <button
                              className="pause-item"
                              onClick={() => beginSignIn(network)}
                            >
                              Connect {label}
                            </button>
                          </>
                        )}
                      </section>
                    );
                  }
                )}

                <small>
                  Primary identity is your preferred account
                  for supported interactions.
                  Publishing currently uses the explicitly
                  authorized Hypersnap identity only.
                </small>

                <>
        <PublishingNetworkSelector
          selection={selectedPublishing}
          onSelect={choosePublishingNetwork}
        />

        {shouldShowHypersnapPublishing(
          selectedPublishing,
          publishing.phase,
          publishing.busy
        ) && (
          <ReactionPublishingPanel publishing={publishing} />
        )}
      </>

                <p>
                  Mode: {
                    publishing.phase === 'active'
                      ? 'Hypersnap reactions enabled'
                      : 'Read-only'
                  }
                </p>
                <p>Presence: Invisible</p>
              </>
            )}

            <button
              data-auth-back
              onClick={playerBack}
            >
              {signingIn ? 'Cancel sign-in' : 'Return to menu'}
            </button>

            <small>D-pad Navigate / Cross Select / Circle Back</small>
          </section>
        ) : controlsOpen ? (
          <section className="controls-reference">
            <table>
              <thead>
                <tr>
                  <th>Action</th>
                  <th>Computer</th>
                  <th>PS5</th>
                </tr>
              </thead>
              <tbody>
                {[
                  ['Start', 'Enter', '✕ / Options'],
                  ['Navigate menus', 'Arrow keys', 'D-pad / Left stick'],
                  ['Select / Interact', 'Enter', '✕ Cross'],
                  ['Return', 'Esc', '○ Circle'],
                  ['Menu', 'M', 'Options'],
                  ['Inventory (Atlas)', 'I', '△ Triangle'],
                  ['Latest (Feed)', 'Home', '△ Triangle'],
                  ['Scroll content', '↑ / ↓', 'Left stick ↑ / ↓'],
                  ['Previous post', '←', 'L1 / D-pad'],
                  ['Next post', '→', 'R1 / D-pad']
                ].map(([action, keyboard, gamepad]) => (
                  <tr key={action}>
                    <th scope="row">{action}</th>
                    <td>{keyboard}</td>
                    <td>{gamepad}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <p className="controls-note">
              Connect a standard USB or Bluetooth controller
              and press a button to activate it.
              Keep the browser window focused.
              Mouse controls are also supported.
            </p>

            <button onClick={() => setControlsOpen(false)}>
              Return to menu
            </button>

            <small>
              Esc / ○ Back · M / Options Resume
            </small>
          </section>
        ) : audioOpen ? (
          <div className="audio-menu">
            {[
              ['Sound palette', soundPalette.name],
              ['Background music', musicOn ? 'On' : 'Off'],
              ['Music volume', `${Math.round(musicLevel * 100)}%`],
              ['Sound effects', soundEnabled ? 'On' : 'Off'],
              ['Effects volume', `${Math.round(effectsLevel * 100)}%`],
              ['Back', '']
            ].map(([label, value], i) => (
              <button
                key={i}
                className={
                  'audio-item' +
                  (audioSelection === i ? ' selected' : '')
                }
                onFocus={() => setAudioSelection(i)}
                onClick={() => selectAudioAction(i)}
              >
                <span>{label}</span>
                <strong>{value}</strong>
              </button>
            ))}

            <p className="audio-description">
              {soundPalette.description}
            </p>

            <small>
              Click or press a key if audio is silent.
            </small>

            <small>
              {connected
                ? 'D-pad Navigate · ✕ Change · ○ Back'
                : 'Arrow keys · Enter · Escape'}
            </small>
          </div>
        ) : appearance ? (
          <div className="appearance-menu">
            {themeMode === 'list' && themes.map((item, i) => (
              <button
                key={item.id}
                className={
                  'theme-item' +
                  (themeSelection === i ? ' selected' : '')
                }
                onFocus={() => setThemeSelection(i)}
                onClick={() => selectTheme(item)}
              >
                <span className="theme-name">
                  {item.name}
                  {theme.id === item.id && ' ✓'}
                </span>

                <span className="theme-swatches">
                  {[
                    item.palette.background,
                    item.palette.surface,
                    item.palette.primary,
                    item.palette.text
                  ].map((color, index) => (
                    <span
                      key={index}
                      style={{ backgroundColor: color }}
                    />
                  ))}
                </span>
              </button>
            ))}

            {themeMode === 'list' && (
              <>
                {[
                  '+ Import theme',
                  'Export active theme',
                  'Remove active custom theme'
                ].map((label, i) => (
                  <button
                    key={label}
                    disabled={i === 2 && !canRemoveTheme}
                    className={
                      'theme-item' +
                      (themeSelection === themes.length + i
                        ? ' selected' : '')
                    }
                    onFocus={() =>
                      setThemeSelection(themes.length + i)
                    }
                    onClick={() =>
                      selectThemeAction(themes.length + i)
                    }
                  >
                    {label}
                  </button>
                ))}
              </>
            )}

            {themeMode === 'import' && (
              <>
                <h2>Import theme JSON</h2>
                <textarea
                  value={themeInput}
                  maxLength={32768}
                  onChange={e => setThemeInput(e.target.value)}
                  placeholder="Paste a Waystone theme JSON"
                />
                <button
                  disabled={!themeInput.trim()}
                  onClick={importCustom}
                >
                  Import theme
                </button>
              </>
            )}

            {themeMode === 'remove' && (
              <>
                <h2>Remove {theme.name}?</h2>
                <p>Waystone will restore the default theme.</p>
                <button onClick={deleteActiveTheme}>
                  Confirm removal
                </button>
              </>
            )}

            {themeError && <p role="alert">{themeError}</p>}

            <button onClick={appearanceBack}>Back</button>

            <small>
              {themeMode === 'remove'
                ? '✕ Confirm · ○ Cancel'
                : themeMode === 'import'
                  ? '✕ Import · ○ Back'
                  : 'D-pad Navigate · ✕ Select · ○ Back'}
            </small>
          </div>
        ) : (
          <>

        <div className="pause-actions">
          {[
            'Resume',
            fullscreen ? 'Exit fullscreen' : 'Enter fullscreen',
            'Appearance',
            'Return to Atlas',
            'Return to title',
            'Audio',
            `Live World replies: ${includeLiveReplies ? 'On' : 'Off'}`,
            'Controls',
            `Remote images: ${
              imageMode === 'automatic'
                ? 'Automatic'
                : 'Click-to-load'
            }`,
            'Player Profile'
          ].map((label, i) => (
            <button
              key={i}
              className={
                'pause-item' +
                (pauseSelection === i ? ' selected' : '')
              }
              onFocus={() => setPauseSelection(i)}
              onClick={() => selectPauseAction(i)}
            >
              {pauseSelection === i ? '▸ ' : '　'}
              {label}
            </button>
          ))}
        </div>

        {fullscreenError && (
          <p role="alert">{fullscreenError}</p>
        )}

        <small>
          {connected
            ? 'D-pad Navigate · ✕ Select · ○ Resume'
            : 'Arrow keys · Enter · Escape'}
        </small>
          </>
        )}
      </dialog>
    </main>
  );
}

applyTheme(loadTheme());

createRoot(document.getElementById('root')!).render(
  <StrictMode><App /></StrictMode>
);
