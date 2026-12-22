import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { io, type Socket } from 'socket.io-client';
import {
  AlertCircle,
  ArrowLeftRight,
  Check,
  Clock,
  Copy,
  FileText,
  Keyboard,
  Mic,
  MicOff,
  PhoneOff,
  Send,
  Sparkles,
  Subtitles,
  Users,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ApiError, coreApi, getStoredToken } from '../lib/api';
import { config } from '../lib/config';
import { formatCountdown, initials, modeLabel } from '../lib/format';
import type { Room, RoomParticipant } from '../types/api';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { StatusPill } from '../components/ui/StatusPill';
import { cn } from '../lib/cn';

interface CaptionState {
  text: string;
  isFinal: boolean;
  updatedAt: number;
}

interface PeerInfo {
  userId: string;
  displayName: string;
}

interface StageMember {
  userId: string;
  displayName: string;
  eloBefore?: number;
  isSelf: boolean;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

function pickRecorderMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  return candidates.find((mime) => {
    try {
      return MediaRecorder.isTypeSupported(mime);
    } catch {
      return false;
    }
  });
}

function VideoSurface({
  stream,
  muted = false,
  mirror = false,
  displayName,
  elo,
  isSelf = false,
  compact = false,
  caption,
  showCaptions = true,
  hasVideo = false,
  lineCount = 0,
  speaking = false,
  onClick,
  swapHint = false,
}: {
  stream: MediaStream | null;
  muted?: boolean;
  mirror?: boolean;
  displayName: string;
  elo?: number;
  isSelf?: boolean;
  compact?: boolean;
  caption?: CaptionState;
  showCaptions?: boolean;
  hasVideo?: boolean;
  lineCount?: number;
  speaking?: boolean;
  onClick?: () => void;
  swapHint?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (stream && el.srcObject !== stream) {
      el.srcObject = stream;
    } else if (!stream && el.srcObject) {
      el.srcObject = null;
    }
    if (stream) {
      el.play().catch(() => {});
    }
  }, [stream]);

  return (
    <div
      onClick={onClick}
      className={cn(
        'group relative h-full w-full overflow-hidden bg-zinc-950 flex items-center justify-center transition-shadow duration-200',
        speaking && 'ring-2 ring-inset ring-emerald-400/80',
        onClick && 'cursor-pointer'
      )}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={muted}
        className={cn(
          'h-full w-full object-cover transition-opacity duration-300',
          mirror && 'scale-x-[-1]',
          stream && hasVideo ? 'opacity-100' : 'opacity-0 absolute inset-0 pointer-events-none'
        )}
      />

      {(!stream || !hasVideo) && (
        <div className="flex flex-col items-center justify-center gap-2.5 px-4 text-center">
          <div
            className={cn(
              'flex items-center justify-center rounded-full border border-white/10 font-semibold text-zinc-100',
              'bg-gradient-to-br from-emerald-500/20 via-zinc-800 to-indigo-500/20',
              compact ? 'h-12 w-12 text-sm' : 'h-24 w-24 text-2xl sm:h-28 sm:w-28 sm:text-3xl'
            )}
          >
            {initials(displayName)}
          </div>
          {!compact && (
            <div>
              <div className="text-base sm:text-lg font-semibold text-zinc-100">{displayName}</div>
              <div className="mt-0.5 text-xs text-zinc-400">
                {stream ? 'Camera off' : 'Connecting video…'}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Subtle bottom edge gradient strictly at bottom so faces stay bright & clear */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/75 to-transparent" />

      {/* YouTube-style Live Caption strictly pinned to the VERY bottom edge (never covers faces) */}
      {showCaptions && caption?.text && (
        <div
          className={cn(
            'pointer-events-none absolute inset-x-2 z-20 flex justify-center',
            compact ? 'bottom-7' : 'bottom-2.5'
          )}
        >
          <div
            className={cn(
              'max-w-[92%] rounded bg-black/80 px-2.5 py-1 text-center backdrop-blur-sm',
              'border border-white/10 leading-snug',
              compact ? 'text-[10px] line-clamp-2' : 'text-xs sm:text-sm md:text-[15px]',
              caption.isFinal ? 'text-white font-medium' : 'text-zinc-200 italic'
            )}
          >
            {caption.text}
          </div>
        </div>
      )}

      {/* Nameplate pill */}
      <div
        className={cn(
          'absolute z-10 flex items-center gap-1.5 rounded-lg bg-black/60 px-2 py-0.5 backdrop-blur-md border border-white/10',
          compact ? 'bottom-1.5 left-1.5 text-[10px]' : 'top-3 left-3 text-xs'
        )}
      >
        <span
          className={cn(
            'h-1.5 w-1.5 rounded-full shrink-0',
            speaking ? 'bg-emerald-400 animate-pulse' : lineCount > 0 ? 'bg-cyan-400' : 'bg-zinc-500'
          )}
        />
        <span className="truncate font-semibold text-zinc-100 max-w-[130px]">
          {displayName}
          {isSelf ? ' (You)' : ''}
        </span>
        {!compact && elo !== undefined && (
          <span className="font-mono text-[10px] text-emerald-300 tabular-nums">{elo}</span>
        )}
        <span className="font-mono text-[10px] text-zinc-300/90 tabular-nums">
          · {lineCount}
        </span>
      </div>

      {/* WhatsApp-style Swap Hint on PiP hover */}
      {swapHint && (
        <div className="pointer-events-none absolute top-2 left-2 z-20 flex items-center gap-1 rounded-md bg-black/65 px-1.5 py-0.5 text-[10px] text-zinc-200 opacity-0 group-hover:opacity-100 transition-opacity">
          <ArrowLeftRight className="h-3 w-3" /> Tap to swap
        </div>
      )}
    </div>
  );
}

export function RoomCallPage() {
  const { id: roomId } = useParams<{ id: string }>();
  const { user, token } = useAuth();
  const navigate = useNavigate();

  const [room, setRoom] = useState<Room | null>(null);
  const [roomClosed, setRoomClosed] = useState(false);
  const [roomLoaded, setRoomLoaded] = useState(false);

  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [remoteHasVideo, setRemoteHasVideo] = useState<Record<string, boolean>>({});
  const [captions, setCaptions] = useState<Record<string, CaptionState>>({});
  const [countsByUser, setCountsByUser] = useState<Record<string, number>>({});
  const [showCaptions, setShowCaptions] = useState(true);
  const [showTypeBar, setShowTypeBar] = useState(false);
  const [draftText, setDraftText] = useState('');

  // WhatsApp-style spotlight toggle: null = default (remote full, self small PiP)
  const [pinnedUserId, setPinnedUserId] = useState<string | null>(null);

  const [micEnabled, setMicEnabled] = useState(false);
  const [camEnabled, setCamEnabled] = useState(false);
  const [ccEnabled, setCcEnabled] = useState(true);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [sttError, setSttError] = useState<string | null>(null);
  const [socketConnected, setSocketConnected] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [endedBanner, setEndedBanner] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const socketRef = useRef<Socket | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const peerConnsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const captionTimersRef = useRef<Record<string, number>>({});
  const activeRecorderRef = useRef<MediaRecorder | null>(null);
  const stopCaptureLoopRef = useRef<(() => Promise<void>) | null>(null);
  const pendingUploadsRef = useRef<Promise<void>[]>([]);
  const seqRef = useRef(0);
  const lastDisplayedSeqRef = useRef(0);

  const setCaptionForUser = useCallback((userId: string, text: string, isFinal: boolean) => {
    setCaptions((prev) => ({
      ...prev,
      [userId]: { text, isFinal, updatedAt: Date.now() },
    }));
    if (captionTimersRef.current[userId]) {
      window.clearTimeout(captionTimersRef.current[userId]);
    }
    if (isFinal) {
      captionTimersRef.current[userId] = window.setTimeout(() => {
        setCaptions((prev) => {
          const curr = prev[userId];
          if (!curr || curr.text !== text) return prev;
          const next = { ...prev };
          delete next[userId];
          return next;
        });
      }, 6000);
    }
  }, []);

  const loadRoom = useCallback(async () => {
    if (!roomId) return;
    try {
      const res = await coreApi.get<{ room: Room }>(`/api/rooms/${roomId}`);
      setRoom(res.room);
      const closed = res.room.callStatus === 'COMPLETED' || res.room.callStatus === 'ENDED';
      setRoomClosed(closed);
      if (closed) {
        setEndedBanner(
          res.room.callStatus === 'COMPLETED'
            ? 'Call completed — your transcript has been queued for English feedback.'
            : 'This room was cancelled.'
        );
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load room.');
    } finally {
      setRoomLoaded(true);
    }
  }, [roomId]);

  const loadRoomRef = useRef(loadRoom);
  loadRoomRef.current = loadRoom;
  const setCaptionRef = useRef(setCaptionForUser);
  setCaptionRef.current = setCaptionForUser;

  useEffect(() => {
    void loadRoom();
  }, [loadRoom]);

  // Countdown timer synced to room.expiresAt
  useEffect(() => {
    if (!room?.expiresAt || room.callStatus !== 'ACTIVE') {
      setSecondsLeft(null);
      return;
    }
    const tick = () => {
      const ms = new Date(room.expiresAt!).getTime() - Date.now();
      setSecondsLeft(Math.max(0, Math.floor(ms / 1000)));
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [room?.expiresAt, room?.callStatus]);

  const pushLocalTracksToPeer = useCallback(
    async (pc: RTCPeerConnection, peerId: string, stream: MediaStream) => {
      const socket = socketRef.current;
      let changed = false;
      for (const track of stream.getTracks()) {
        const alreadySent = pc.getSenders().some((s) => s.track === track);
        if (alreadySent) continue;
        const sameKindSender = pc.getSenders().find((s) => s.track?.kind === track.kind);
        if (sameKindSender) {
          await sameKindSender.replaceTrack(track);
        } else {
          pc.addTrack(track, stream);
          changed = true;
        }
      }
      if (changed && socket && roomId && pc.signalingState === 'stable') {
        try {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          socket.emit('offer', { roomId, to: peerId, sdp: offer });
        } catch {
          // ignore transient renegotiation race
        }
      }
    },
    [roomId]
  );

  const acquireMedia = useCallback(
    async (wantVideo: boolean, wantAudio: boolean) => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: wantVideo
            ? { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }
            : false,
          audio: wantAudio
            ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
            : false,
        });
        localStreamRef.current = stream;
        setLocalStream(stream);
        setMicEnabled(stream.getAudioTracks().some((t) => t.enabled));
        setCamEnabled(stream.getVideoTracks().some((t) => t.enabled));
        for (const [peerId, pc] of peerConnsRef.current.entries()) {
          await pushLocalTracksToPeer(pc, peerId, stream);
        }
        return stream;
      } catch {
        if (wantVideo && wantAudio) {
          try {
            const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true });
            localStreamRef.current = audioOnly;
            setLocalStream(audioOnly);
            setMicEnabled(true);
            setCamEnabled(false);
            for (const [peerId, pc] of peerConnsRef.current.entries()) {
              await pushLocalTracksToPeer(pc, peerId, audioOnly);
            }
            setError('Camera unavailable — joined with microphone only.');
            return audioOnly;
          } catch {
            setError('Camera/microphone permission denied. Use the keyboard button to send captions.');
            return null;
          }
        }
        setError('Could not access camera or microphone.');
        return null;
      }
    },
    [pushLocalTracksToPeer]
  );

  const sendTranscriptChunk = useCallback(
    (text: string, isFinal = true) => {
      const clean = text.trim();
      if (!clean || !roomId || !socketRef.current || !user) return;
      setCaptionRef.current(user.id, clean, isFinal);
      const timestamp = new Date().toISOString();
      socketRef.current.emit(
        'transcript-chunk',
        { roomId, text: clean, timestamp, isFinal },
        (res: any) => {
          if (isFinal && res?.ok && res?.stored) {
            setCountsByUser((prev) => ({ ...prev, [user.id]: (prev[user.id] ?? 0) + 1 }));
          } else if (isFinal && res && !res.ok) {
            setSttError(`Caption save failed: ${res.error || 'unknown error'}`);
          }
        }
      );
    },
    [roomId, user]
  );

  // Fast cross-browser verbatim Whisper loop (~1.6s chunks, non-blocking uploads, Hindi/Hinglish/English exact)
  useEffect(() => {
    if (!localStream || !socketConnected || roomClosed || !ccEnabled || !micEnabled || !user) {
      setIsSpeaking(false);
      return;
    }
    const audioTracks = localStream.getAudioTracks();
    if (audioTracks.length === 0 || typeof MediaRecorder === 'undefined') {
      return;
    }

    let cancelled = false;
    const audioStream = new MediaStream(audioTracks);
    const mimeType = pickRecorderMimeType();

    let audioCtx: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    let dataArr: Uint8Array<ArrayBuffer> | null = null;
    let peakEnergyInChunk = 0;

    try {
      const AC = window.AudioContext || (window as any).webkitAudioContext;
      audioCtx = new AC();
      const source = audioCtx.createMediaStreamSource(audioStream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      dataArr = new Uint8Array(new ArrayBuffer(analyser.fftSize));
      if (audioCtx.state === 'suspended') {
        void audioCtx.resume();
      }
    } catch {
      analyser = null;
    }

    const energyTimer = window.setInterval(() => {
      if (!analyser || !dataArr || cancelled) return;
      analyser.getByteTimeDomainData(dataArr);
      let sumSq = 0;
      for (let i = 0; i < dataArr.length; i++) {
        const v = (dataArr[i] - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / dataArr.length);
      if (rms > peakEnergyInChunk) peakEnergyInChunk = rms;
      setIsSpeaking(rms > 0.022);
    }, 90);

    const transcribeBlob = (blob: Blob, seq: number) => {
      if (blob.size < 900) return;
      const jwtToken = getStoredToken();
      if (!jwtToken) return;
      setIsTranscribing(true);

      const job = (async () => {
        try {
          const resp = await fetch(`${config.aiApiUrl}/api/transcribe`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${jwtToken}`,
              'Content-Type': blob.type || mimeType || 'audio/webm',
            },
            body: blob,
          });
          if (!resp.ok) {
            if (resp.status !== 429) {
              setSttError(`Caption service unavailable (HTTP ${resp.status}).`);
            }
            return;
          }
          const data = (await resp.json()) as { text?: string };
          const text = (data.text || '').trim();
          if (text) {
            setSttError(null);
            // Save every final spoken line; only overwrite visible caption if it's newer
            if (seq >= lastDisplayedSeqRef.current) {
              lastDisplayedSeqRef.current = seq;
            }
            sendTranscriptChunk(text, true);
          }
        } catch {
          // transient hiccup
        } finally {
          setIsTranscribing(false);
        }
      })();

      pendingUploadsRef.current.push(job);
      void job.finally(() => {
        pendingUploadsRef.current = pendingUploadsRef.current.filter((p) => p !== job);
      });
    };

    const runChunk = () => {
      if (cancelled) return;
      let recorder: MediaRecorder;
      try {
        recorder = mimeType
          ? new MediaRecorder(audioStream, { mimeType })
          : new MediaRecorder(audioStream);
      } catch {
        setSttError('Audio recording unsupported on this browser — use keyboard icon to send captions.');
        return;
      }

      const chunks: Blob[] = [];
      peakEnergyInChunk = 0;
      const seq = ++seqRef.current;
      activeRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };

      recorder.onstop = () => {
        const peak = peakEnergyInChunk;
        const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' });
        if (peak > 0.015 || analyser === null) {
          transcribeBlob(blob, seq);
        }
        if (!cancelled) {
          window.setTimeout(runChunk, 20);
        }
      };

      try {
        recorder.start();
        window.setTimeout(() => {
          if (recorder.state === 'recording') {
            recorder.stop();
          }
        }, 1600);
      } catch {
        if (!cancelled) window.setTimeout(runChunk, 300);
      }
    };

    runChunk();

    stopCaptureLoopRef.current = async () => {
      cancelled = true;
      window.clearInterval(energyTimer);
      setIsSpeaking(false);
      const rec = activeRecorderRef.current;
      if (rec && rec.state === 'recording') {
        await new Promise<void>((resolve) => {
          const prevStop = rec.onstop;
          rec.onstop = (ev) => {
            if (typeof prevStop === 'function') prevStop.call(rec, ev);
            resolve();
          };
          rec.stop();
          window.setTimeout(resolve, 450);
        });
      }
      if (pendingUploadsRef.current.length > 0) {
        await Promise.race([
          Promise.allSettled(pendingUploadsRef.current),
          new Promise((r) => setTimeout(r, 1800)),
        ]);
      }
    };

    return () => {
      cancelled = true;
      window.clearInterval(energyTimer);
      setIsSpeaking(false);
      const rec = activeRecorderRef.current;
      activeRecorderRef.current = null;
      if (rec && rec.state === 'recording') {
        try {
          rec.onstop = null;
          rec.stop();
        } catch {
          // ignore
        }
      }
      audioCtx?.close().catch(() => {});
      stopCaptureLoopRef.current = null;
    };
  }, [localStream, socketConnected, roomClosed, ccEnabled, micEnabled, user, sendTranscriptChunk]);

  // Single stable WebRTC + Socket.IO lifecycle
  useEffect(() => {
    if (!roomId || !token || !user || !roomLoaded || roomClosed) return;

    let active = true;
    let socket: Socket | null = null;

    const connectTimer = window.setTimeout(() => {
      if (!active) return;

      socket = io(config.socketUrl, {
        auth: { token },
        transports: ['websocket', 'polling'],
      });
      socketRef.current = socket;

      const updateRemoteVideoPresence = (peerId: string, stream: MediaStream) => {
        const hasLiveVideo = stream
          .getVideoTracks()
          .some((t) => t.readyState === 'live' && !t.muted && t.enabled);
        setRemoteHasVideo((prev) => ({
          ...prev,
          [peerId]: hasLiveVideo || stream.getVideoTracks().length > 0,
        }));
      };

      const getOrCreatePC = (peerId: string): RTCPeerConnection => {
        const existing = peerConnsRef.current.get(peerId);
        if (existing) return existing;

        const pc = new RTCPeerConnection(RTC_CONFIG);
        peerConnsRef.current.set(peerId, pc);

        if (localStreamRef.current) {
          for (const track of localStreamRef.current.getTracks()) {
            pc.addTrack(track, localStreamRef.current);
          }
        }

        pc.onicecandidate = (event) => {
          if (event.candidate && socket) {
            socket.emit('ice-candidate', {
              roomId,
              to: peerId,
              candidate: event.candidate.toJSON(),
            });
          }
        };

        pc.ontrack = (event) => {
          const stream = event.streams[0] || new MediaStream([event.track]);
          setRemoteStreams((prev) => ({ ...prev, [peerId]: stream }));
          updateRemoteVideoPresence(peerId, stream);
          event.track.onmute = () => updateRemoteVideoPresence(peerId, stream);
          event.track.onunmute = () => updateRemoteVideoPresence(peerId, stream);
          event.track.onended = () => updateRemoteVideoPresence(peerId, stream);
        };

        return pc;
      };

      const emitJoin = () => {
        if (!socket) return;
        socket.emit('join-room', { roomId }, (res: any) => {
          if (!res?.ok) {
            if (res?.error === 'room_closed') {
              setRoomClosed(true);
              setEndedBanner('This call has already ended. Open the report to view results.');
              void loadRoomRef.current();
              return;
            }
            if (res?.error === 'not_a_participant') {
              setError('You are not a participant in this room. Join it from Create / Join.');
            }
            return;
          }
          if (Array.isArray(res.peers)) {
            setPeers(res.peers);
            for (const p of res.peers as PeerInfo[]) {
              const pc = getOrCreatePC(p.userId);
              pc.createOffer()
                .then((offer) => pc.setLocalDescription(offer).then(() => offer))
                .then((offer) => socket?.emit('offer', { roomId, to: p.userId, sdp: offer }))
                .catch(() => {});
            }
          }
        });
      };

      const init = async () => {
        await acquireMedia(true, true);
        if (!active) return;
        if (socket?.connected) emitJoin();
      };

      socket.on('connect', () => {
        setSocketConnected(true);
        emitJoin();
      });

      socket.on('disconnect', () => setSocketConnected(false));

      socket.on('peer-joined', (data: PeerInfo) => {
        setPeers((prev) => (prev.some((p) => p.userId === data.userId) ? prev : [...prev, data]));
        void loadRoomRef.current();
      });

      socket.on('peer-left', (data: PeerInfo) => {
        setPeers((prev) => prev.filter((p) => p.userId !== data.userId));
        setPinnedUserId((prev) => (prev === data.userId ? null : prev));
        const pc = peerConnsRef.current.get(data.userId);
        if (pc) {
          pc.close();
          peerConnsRef.current.delete(data.userId);
        }
        setRemoteStreams((prev) => {
          const next = { ...prev };
          delete next[data.userId];
          return next;
        });
        setRemoteHasVideo((prev) => {
          const next = { ...prev };
          delete next[data.userId];
          return next;
        });
        void loadRoomRef.current();
      });

      socket.on('offer', async (data: { from: string; sdp: RTCSessionDescriptionInit }) => {
        const pc = getOrCreatePC(data.from);
        try {
          if (pc.signalingState !== 'stable') {
            const polite = user.id < data.from;
            if (!polite) return;
            await pc.setLocalDescription({ type: 'rollback' });
          }
          await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socket?.emit('answer', { roomId, to: data.from, sdp: answer });
        } catch {
          // ignore glare
        }
      });

      socket.on('answer', async (data: { from: string; sdp: RTCSessionDescriptionInit }) => {
        const pc = peerConnsRef.current.get(data.from);
        if (pc && pc.signalingState === 'have-local-offer') {
          await pc.setRemoteDescription(new RTCSessionDescription(data.sdp)).catch(() => {});
        }
      });

      socket.on('ice-candidate', async (data: { from: string; candidate: RTCIceCandidateInit }) => {
        const pc = peerConnsRef.current.get(data.from);
        if (pc && data.candidate) {
          await pc.addIceCandidate(new RTCIceCandidate(data.candidate)).catch(() => {});
        }
      });

      socket.on(
        'transcript-chunk',
        (seg: { userId: string; displayName: string; text: string; isFinal?: boolean }) => {
          if (seg?.userId && seg?.text) {
            setCaptionRef.current(seg.userId, seg.text, seg.isFinal !== false);
            if (seg.isFinal !== false) {
              setCountsByUser((prev) => ({
                ...prev,
                [seg.userId]: (prev[seg.userId] ?? 0) + 1,
              }));
            }
          }
        }
      );

      socket.on('room-ended', (payload: { reason?: string }) => {
        setRoomClosed(true);
        setEndedBanner(
          payload?.reason === 'cancelled'
            ? 'This room was cancelled before analysis.'
            : 'Call ended — transcript saved and queued for English feedback.'
        );
        void loadRoomRef.current();
      });

      void init();
    }, 60);

    return () => {
      active = false;
      window.clearTimeout(connectTimer);
      if (socket) {
        socket.disconnect();
        socketRef.current = null;
      }
      peerConnsRef.current.forEach((pc) => pc.close());
      peerConnsRef.current.clear();
      localStreamRef.current?.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
      Object.values(captionTimersRef.current).forEach((id) => window.clearTimeout(id));
    };
  }, [roomId, token, user, roomLoaded, roomClosed, acquireMedia]);

  const toggleMic = async () => {
    const stream = localStreamRef.current;
    const audioTracks = stream?.getAudioTracks() ?? [];
    if (audioTracks.length === 0) {
      await acquireMedia(camEnabled, true);
      return;
    }
    const next = !micEnabled;
    audioTracks.forEach((t) => (t.enabled = next));
    setMicEnabled(next);
  };

  const toggleCamera = async () => {
    const stream = localStreamRef.current;
    const videoTracks = stream?.getVideoTracks() ?? [];
    if (videoTracks.length === 0) {
      try {
        const camStream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
        });
        const newTrack = camStream.getVideoTracks()[0];
        if (!newTrack) return;
        const targetStream = stream ?? new MediaStream();
        targetStream.addTrack(newTrack);
        localStreamRef.current = targetStream;
        setLocalStream(new MediaStream(targetStream.getTracks()));
        setCamEnabled(true);
        for (const [peerId, pc] of peerConnsRef.current.entries()) {
          await pushLocalTracksToPeer(pc, peerId, targetStream);
        }
      } catch {
        setError('Could not enable camera. Check browser permissions.');
      }
      return;
    }
    const next = !camEnabled;
    videoTracks.forEach((t) => (t.enabled = next));
    setCamEnabled(next);
  };

  const handleManualSend = (e: FormEvent) => {
    e.preventDefault();
    if (!draftText.trim()) return;
    setShowCaptions(true);
    sendTranscriptChunk(draftText, true);
    setDraftText('');
  };

  const copyRoomId = () => {
    if (!roomId) return;
    navigator.clipboard.writeText(roomId).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleEndCall = async (reason: 'COMPLETED' | 'CANCELLED') => {
    if (!roomId) return;
    setActionBusy(true);
    setError(null);
    if (stopCaptureLoopRef.current) {
      await stopCaptureLoopRef.current();
    }
    try {
      await coreApi.post(`/api/rooms/${roomId}/end`, { reason });
      if (reason === 'COMPLETED') navigate(`/rooms/${roomId}/report`);
      else navigate('/');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not end call.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleLeave = async () => {
    if (!roomId) return;
    setActionBusy(true);
    if (stopCaptureLoopRef.current) {
      await stopCaptureLoopRef.current();
    }
    try {
      await coreApi.post(`/api/rooms/${roomId}/leave`);
      navigate('/');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not leave room.');
    } finally {
      setActionBusy(false);
    }
  };

  const remoteParticipants: RoomParticipant[] = (room?.participants ?? []).filter(
    (p) => p.userId !== user?.id
  );
  const remoteList: StageMember[] = [
    ...remoteParticipants.map((p) => ({
      userId: p.userId,
      displayName: p.displayName,
      eloBefore: p.eloBefore,
      isSelf: false,
    })),
    ...peers
      .filter((p) => p.userId !== user?.id && !remoteParticipants.some((rp) => rp.userId === p.userId))
      .map((p) => ({ userId: p.userId, displayName: p.displayName, isSelf: false })),
  ];

  const selfMember: StageMember | null = user
    ? { userId: user.id, displayName: user.displayName, isSelf: true }
    : null;

  const allMembers: StageMember[] = [...remoteList, ...(selfMember ? [selfMember] : [])];

  // WhatsApp-style layout logic:
  // - In 1-on-1 (or when someone is pinned): one person fills the stage, everyone else sits in the PiP corner.
  // - Default in 1-on-1: remote is BIG, self is small PiP. Tap the PiP tile to swap!
  // - Default in GD (3+): remotes share grid, self is small PiP. Tap any tile (or self) to enlarge them!
  const isOneOnOne = remoteList.length === 1;
  const effectivePinned = pinnedUserId && allMembers.some((m) => m.userId === pinnedUserId)
    ? pinnedUserId
    : isOneOnOne
      ? remoteList[0].userId
      : null;

  const mainMembers: StageMember[] = effectivePinned
    ? allMembers.filter((m) => m.userId === effectivePinned)
    : remoteList;

  const pipMembers: StageMember[] = effectivePinned
    ? allMembers.filter((m) => m.userId !== effectivePinned)
    : selfMember
      ? [selfMember]
      : [];

  const renderMember = (m: StageMember, compact: boolean, onClick?: () => void, swapHint = false) => (
    <VideoSurface
      stream={m.isSelf ? localStream : remoteStreams[m.userId] ?? null}
      muted={m.isSelf}
      mirror={m.isSelf}
      isSelf={m.isSelf}
      compact={compact}
      displayName={m.displayName}
      elo={m.eloBefore}
      hasVideo={m.isSelf ? camEnabled : remoteHasVideo[m.userId] ?? false}
      caption={captions[m.userId]}
      showCaptions={showCaptions}
      lineCount={countsByUser[m.userId] ?? 0}
      speaking={m.isSelf ? isSpeaking : false}
      onClick={onClick}
      swapHint={swapHint}
    />
  );

  const myCount = user ? countsByUser[user.id] ?? 0 : 0;
  const totalSaved = Object.values(countsByUser).reduce((a, b) => a + b, 0);
  const remoteHasSpoken = remoteList.some((p) => (countsByUser[p.userId] ?? 0) >= 2);

  return (
    <div className="space-y-3">
      {/* Compact top bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-zinc-900 px-4 py-2.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {room && <StatusPill status={room.callStatus} />}
            {room && <Badge tone={room.isRated ? 'amber' : 'neutral'}>{room.isRated ? 'Rated' : 'Casual'}</Badge>}
            {room && <Badge tone="indigo">{modeLabel(room.mode)}</Badge>}
            <span
              className={cn(
                'inline-flex items-center gap-1.5 text-[11px] font-medium',
                socketConnected ? 'text-emerald-300' : 'text-zinc-500'
              )}
            >
              <span
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  socketConnected ? 'bg-emerald-400' : 'bg-zinc-600'
                )}
              />
              {socketConnected ? 'Live' : 'Connecting…'}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <h1 className="truncate text-base font-semibold tracking-tight text-zinc-50">
              {room?.topic || room?.matchedTopic?.title || 'Live Video Room'}
            </h1>
            <button
              type="button"
              onClick={copyRoomId}
              className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-400 hover:text-emerald-300 cursor-pointer"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied ID' : 'Copy ID'}
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <Badge tone={totalSaved >= 6 && myCount >= 2 ? 'emerald' : ccEnabled ? 'cyan' : 'amber'}>
            <Subtitles className="h-3 w-3" />
            {isTranscribing
              ? `Live CC · ${totalSaved}`
              : ccEnabled
                ? `CC On · ${totalSaved} saved`
                : `CC Off · ${totalSaved} saved`}
          </Badge>
          <span className="inline-flex items-center gap-1.5 text-xs text-zinc-400">
            <Users className="h-3.5 w-3.5" />
            {room?.participants.length ?? 1}/{room?.maxParticipants ?? 2}
          </span>
          {secondsLeft !== null && (
            <div className="flex items-center gap-1.5 rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-3 py-1 font-mono text-sm font-semibold text-cyan-200 tabular-nums">
              <Clock className="h-3.5 w-3.5" />
              {formatCountdown(secondsLeft)}
            </div>
          )}
        </div>
      </div>

      {room?.callStatus === 'ACTIVE' && myCount === 0 && remoteHasSpoken && (
        <div className="flex items-center gap-2 rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-4 py-2 text-xs text-cyan-100">
          <Mic className="h-4 w-4 shrink-0 text-cyan-300" />
          <span>
            Your mic shows <strong>0 lines</strong> so far — speak closer or use headphones so the
            other device&apos;s mic doesn&apos;t pick up your voice.
          </span>
        </div>
      )}

      {(error || sttError) && (
        <div className="flex items-center justify-between gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-100">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-amber-300" />
            <span>{error || sttError}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setSttError(null);
            }}
            className="text-amber-200 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {endedBanner && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3">
          <div className="flex items-center gap-2 text-sm text-emerald-100">
            <Sparkles className="h-4 w-4 text-emerald-300" />
            <span>{endedBanner}</span>
          </div>
          <Link to={`/rooms/${roomId}/report`}>
            <Button size="sm" icon={<FileText className="h-3.5 w-3.5" />}>
              Open Report
            </Button>
          </Link>
        </div>
      )}

      {/* VIDEO STAGE (captions cleanly at very bottom edge; controls sit BELOW frame!) */}
      <div className="relative h-[64vh] min-h-[420px] max-h-[700px] w-full overflow-hidden rounded-2xl border border-white/[0.08] bg-zinc-950">
        {mainMembers.length === 0 ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-4 px-6 text-center">
            <div className="flex h-20 w-20 items-center justify-center rounded-full border border-white/10 bg-white/[0.04]">
              <Users className="h-9 w-9 text-zinc-500" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-zinc-100">Waiting for participants…</h2>
              <p className="mt-1 max-w-sm text-xs text-zinc-400">
                Share the Room ID to invite someone, or wait for your match to join.
              </p>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={copyRoomId}
              icon={copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            >
              {copied ? 'Room ID Copied' : 'Copy Room ID'}
            </Button>
          </div>
        ) : (
          <div
            className={cn(
              'h-full w-full gap-1.5 bg-zinc-900',
              mainMembers.length === 1
                ? 'block'
                : mainMembers.length === 2
                  ? 'grid grid-cols-1 sm:grid-cols-2'
                  : 'grid grid-cols-2 grid-rows-2'
            )}
          >
            {mainMembers.map((m) => (
              <div key={m.userId} className="relative h-full w-full overflow-hidden">
                {renderMember(
                  m,
                  false,
                  mainMembers.length > 1 ? () => setPinnedUserId(m.userId) : undefined,
                  mainMembers.length > 1
                )}
              </div>
            ))}
          </div>
        )}

        {/* FLOATING PiP CORNER TILE(S) — Click any tile to swap big/small (WhatsApp style!) */}
        {pipMembers.length > 0 && (
          <div className="absolute right-3.5 bottom-3.5 z-30 flex flex-col gap-2.5">
            {pipMembers.map((m) => (
              <div
                key={m.userId}
                className="relative w-36 sm:w-44 md:w-52 aspect-video overflow-hidden rounded-xl border border-white/25 bg-zinc-900 shadow-2xl transition-transform hover:scale-[1.03]"
              >
                {renderMember(
                  m,
                  true,
                  () => setPinnedUserId((prev) => (prev === m.userId ? null : m.userId)),
                  true
                )}
                {m.isSelf && (
                  <div className="pointer-events-none absolute top-1.5 right-1.5 z-20 flex items-center gap-1">
                    {!micEnabled && (
                      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-rose-500/85 text-white">
                        <MicOff className="h-3 w-3" />
                      </span>
                    )}
                    {!camEnabled && (
                      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-zinc-800/85 text-zinc-200">
                        <VideoOff className="h-3 w-3" />
                      </span>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Unpin shortcut button when viewing someone pinned in a GD */}
        {pinnedUserId && !isOneOnOne && (
          <button
            type="button"
            onClick={() => setPinnedUserId(null)}
            className="absolute top-3 right-3 z-30 inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-black/65 px-2.5 py-1 text-xs font-medium text-zinc-200 hover:bg-black/80 cursor-pointer"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" /> Grid View
          </button>
        )}
      </div>

      {/* OPTIONAL INLINE CAPTION COMPOSER (below video) */}
      {showTypeBar && (
        <form
          onSubmit={handleManualSend}
          className="flex items-center gap-2 rounded-xl border border-white/10 bg-zinc-900 p-2"
        >
          <input
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            placeholder="Type exact caption in Hindi, Hinglish, or English…"
            autoFocus
            className="flex-1 bg-transparent px-3 py-1.5 text-sm text-zinc-100 placeholder-zinc-500 focus:outline-none"
          />
          <Button type="submit" size="sm" disabled={!draftText.trim() || !socketConnected}>
            <Send className="h-3.5 w-3.5" />
          </Button>
        </form>
      )}

      {/* CLEAN CONTROL BAR BELOW VIDEO (never overlaps faces or captions!) */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-zinc-900 px-4 py-2.5">
        <div className="hidden sm:flex items-center gap-2 text-xs text-zinc-500">
          <ArrowLeftRight className="h-3.5 w-3.5" />
          <span>Click small video to swap big / small</span>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2 mx-auto sm:mx-0">
          <button
            type="button"
            onClick={toggleMic}
            title={micEnabled ? 'Mute microphone' : 'Unmute microphone'}
            className={cn(
              'flex h-10 w-10 items-center justify-center rounded-xl transition-colors cursor-pointer',
              micEnabled
                ? 'bg-zinc-800 text-zinc-100 hover:bg-zinc-700'
                : 'bg-rose-500/85 text-white hover:bg-rose-500'
            )}
          >
            {micEnabled ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={toggleCamera}
            title={camEnabled ? 'Turn camera off' : 'Turn camera on'}
            className={cn(
              'flex h-10 w-10 items-center justify-center rounded-xl transition-colors cursor-pointer',
              camEnabled
                ? 'bg-zinc-800 text-zinc-100 hover:bg-zinc-700'
                : 'bg-rose-500/85 text-white hover:bg-rose-500'
            )}
          >
            {camEnabled ? <Video className="h-4 w-4" /> : <VideoOff className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={() => {
              setCcEnabled((v) => !v);
              setShowCaptions(true);
            }}
            title={ccEnabled ? 'Pause live captions' : 'Resume live captions'}
            className={cn(
              'flex h-10 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold transition-colors cursor-pointer',
              ccEnabled
                ? 'bg-emerald-500 text-zinc-50 hover:bg-emerald-400'
                : 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
            )}
          >
            <Subtitles className="h-4 w-4" />
            <span>{ccEnabled ? 'CC On' : 'CC Off'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowTypeBar((v) => !v)}
            title="Type a caption manually"
            className={cn(
              'flex h-10 w-10 items-center justify-center rounded-xl transition-colors cursor-pointer',
              showTypeBar
                ? 'bg-indigo-500/30 text-indigo-200 border border-indigo-400/40'
                : 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
            )}
          >
            <Keyboard className="h-4 w-4" />
          </button>

          {allMembers.length > 1 && (
            <button
              type="button"
              onClick={() =>
                setPinnedUserId((prev) =>
                  prev === user?.id ? remoteList[0]?.userId ?? null : user?.id ?? null
                )
              }
              title="Swap self / partner video"
              className="flex h-10 items-center gap-1.5 rounded-xl bg-zinc-800 px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-700 transition-colors cursor-pointer"
            >
              <ArrowLeftRight className="h-3.5 w-3.5" />
              <span className="hidden md:inline">Swap</span>
            </button>
          )}

          <div className="mx-1 h-6 w-px bg-white/10 hidden sm:block" />

          {room?.callStatus === 'ACTIVE' && (
            <Button
              size="sm"
              loading={actionBusy}
              onClick={() => handleEndCall('COMPLETED')}
              className="h-10 rounded-xl px-4"
              icon={<Sparkles className="h-3.5 w-3.5" />}
            >
              End & Analyze
            </Button>
          )}
          {room?.callStatus === 'WAITING' && (
            <Button
              variant="secondary"
              size="sm"
              loading={actionBusy}
              onClick={() => handleEndCall('CANCELLED')}
              className="h-10 rounded-xl px-3"
            >
              Cancel
            </Button>
          )}
          <button
            type="button"
            onClick={handleLeave}
            disabled={actionBusy}
            title="Leave room"
            className="flex h-10 w-10 items-center justify-center rounded-xl bg-rose-600 text-white hover:bg-rose-500 transition-colors cursor-pointer disabled:opacity-50"
          >
            <PhoneOff className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
