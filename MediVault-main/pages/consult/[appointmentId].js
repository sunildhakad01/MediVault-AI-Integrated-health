import { useState, useEffect, useRef, useCallback } from "react";
import { useRouter } from "next/router";
import Head from "next/head";
import toast from "react-hot-toast";
import apiClient, { errorMessage } from "../../utils/api";
import dynamic from "next/dynamic";
import { useAuth } from "../../context/AuthContext";
import { PatientBannerView, usePatientBanner } from "../../components/clinical/PatientBanner";
import { Skeleton } from "../../components/ui/states";
import { useAutosave } from "../../lib/offline/useAutosave";
import { API_ORIGIN } from "../../lib/apiOrigin";

import {
  FiMic, FiMicOff, FiVideo, FiVideoOff, FiPhoneOff, FiSend, FiUserCheck, FiRefreshCw,
} from "react-icons/fi";

// The Rx drawer (Radix) loads when first opened (Phase 8.10).
const Drawer = dynamic(() => import("../../components/ui/overlay").then((m) => m.Drawer), { ssr: false });
// Loaded only when the doctor opens the Rx drawer (keeps the call screen light).
const DoctorPrescribeMedicine = dynamic(() => import("../../components/doctor/DoctorPrescribeMedicine"), {
  ssr: false,
  loading: () => <Skeleton lines={6} />,
});

const API_URL = API_ORIGIN;
const SIGNALING_EVENTS = ["webrtc-offer", "webrtc-answer", "webrtc-ice", "renegotiate"];

export default function ConsultRoomPage() {
  const router = useRouter();
  const { user, loading: sessionLoading } = useAuth();
  const { appointmentId } = router.query;

  const [phase, setPhase] = useState("connecting"); // connecting | waiting | in_call | ended | error
  const [error, setError] = useState(null);
  const [role, setRole] = useState(null);
  const [patientWaiting, setPatientWaiting] = useState(false);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [audioOnly, setAudioOnly] = useState(false);
  const [unstable, setUnstable] = useState(false);
  const [messages, setMessages] = useState([]);
  const [chatInput, setChatInput] = useState("");
  const [notes, setNotes] = useState("");
  const [savingNotes, setSavingNotes] = useState(false);
  // Doctor only: the appointment's patient, pinned for the banner and the in-page Rx drawer.
  const [patientId, setPatientId] = useState(null);
  const [rxOpen, setRxOpen] = useState(false);
  const banner = usePatientBanner(role === "doctor" ? patientId : null);
  const pinned = banner.data?.data ?? null;
  // Notes typed during the call are kept on this device (encrypted) until saved, so a dropped
  // call, reconnect or reload never loses them (F-FE-5). "Save note" appends to the server
  // note, so there is no server autosave here.
  const notesDraft = useAutosave({ formKey: `teleconsult-notes:${appointmentId}`, value: notes, ready: role === "doctor" });

  const socketRef = useRef(null);
  const pcRef = useRef(null);
  const initiatorRef = useRef(false);
  const iceServersRef = useRef([]);
  const localStreamRef = useRef(null);
  const localVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const chatEndRef = useRef(null);

  const closePeer = useCallback(() => {
    const socket = socketRef.current;
    if (socket) SIGNALING_EVENTS.forEach((e) => socket.off(e));
    pcRef.current?.close();
    pcRef.current = null;
  }, []);

  const cleanup = useCallback(() => {
    closePeer();
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    socketRef.current?.removeAllListeners();
    socketRef.current?.disconnect();
    socketRef.current = null;
  }, [closePeer]);

  /** Camera + microphone, or microphone alone if the camera is unavailable. */
  const localMedia = useCallback(async () => {
    if (localStreamRef.current) return localStreamRef.current;
    try {
      localStreamRef.current = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      setAudioOnly(false);
    } catch (videoErr) {
      localStreamRef.current = await navigator.mediaDevices.getUserMedia({ audio: true });
      setAudioOnly(true);
      setCamOn(false);
      toast(`Joined with audio only (${videoErr.name === "NotAllowedError" ? "camera blocked" : "camera unavailable"})`);
    }
    if (localVideoRef.current) localVideoRef.current.srcObject = localStreamRef.current;
    return localStreamRef.current;
  }, []);

  /** (Re)builds the peer connection. The server decided who sends the offer. */
  const startWebRTC = useCallback(async () => {
    const socket = socketRef.current;
    if (!socket) return;
    closePeer();
    let stream;
    try {
      stream = await localMedia();
    } catch {
      setError("Could not access the microphone. Check browser permissions.");
      setPhase("error");
      return;
    }
    const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
    pcRef.current = pc;
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    pc.ontrack = (e) => {
      if (remoteVideoRef.current) remoteVideoRef.current.srcObject = e.streams[0];
    };
    pc.onicecandidate = (e) => {
      if (e.candidate) socket.emit("webrtc-ice", e.candidate);
    };
    pc.onconnectionstatechange = () => {
      setUnstable(["failed", "disconnected"].includes(pc.connectionState));
    };

    socket.on("webrtc-ice", async (candidate) => {
      try {
        await pc.addIceCandidate(candidate);
      } catch (err) {
        console.warn("Ignoring ICE candidate:", err.message);
      }
    });

    const sendOffer = async () => {
      const offer = await pc.createOffer({ iceRestart: true });
      await pc.setLocalDescription(offer);
      socket.emit("webrtc-offer", offer);
    };
    if (initiatorRef.current) {
      socket.on("webrtc-answer", (answer) => pc.setRemoteDescription(answer));
      socket.on("renegotiate", () => void sendOffer());
      await sendOffer();
    } else {
      socket.on("webrtc-offer", async (offer) => {
        await pc.setRemoteDescription(offer);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        socket.emit("webrtc-answer", answer);
      });
      // Ask the initiator for a fresh offer (after a reload or a dropped connection).
      socket.emit("renegotiate");
    }
  }, [closePeer, localMedia]);

  useEffect(() => {
    // On a hard load (a link, or a reload after a dropped call) the session is still being read.
    if (!appointmentId || sessionLoading) return;
    if (!user) {
      router.replace("/login");
      return;
    }
    let cancelled = false;

    (async () => {
      try {
        const { data } = await apiClient.get("/v1/telemed/ice-servers");
        iceServersRef.current = data.data.iceServers;
      } catch (err) {
        // Direct connections still work on the same network; relay (TURN) does not.
        toast.error(errorMessage(err) || "Relay servers unavailable — calls across networks may fail");
      }
      if (cancelled) return;

      // The session cookie authenticates the socket (checked again on every join). The client
      // library is fetched here, in parallel with the ICE lookup's tail, not with the page.
      const { io } = await import("socket.io-client");
      if (cancelled) return;
      const socket = io(API_URL, { path: "/telemed", withCredentials: true });
      socketRef.current = socket;

      socket.on("connect_error", (err) => {
        setError(err.message || "Could not connect to the consultation server");
        setPhase("error");
      });
      socket.on("disconnect", () => setUnstable(true));

      // Every (re)connect joins again; the server re-checks the session and the appointment.
      socket.on("connect", () => {
        setUnstable(false);
        socket.emit("join", { appointmentId }, (res) => {
          if (res?.error) {
            setError(res.error);
            setPhase("error");
            return;
          }
          setRole(res.role);
          initiatorRef.current = !!res.initiator;
          if (res.role === "doctor") {
            setPatientWaiting(!!res.patientWaiting);
            setPatientId(res.patientId ?? null);
          }
          setPhase(res.admitted ? "in_call" : "waiting");
          if (res.admitted) void startWebRTC();
        });
      });

      socket.on("patient-waiting", ({ patientName }) => {
        setPatientWaiting(true);
        toast(`${patientName} is in the waiting room`, { icon: "🪑" });
      });
      socket.on("admitted", () => {
        setPhase("in_call");
        void startWebRTC();
      });
      socket.on("chat-message", (msg) => setMessages((m) => [...m, msg]));
      socket.on("call-ended", () => {
        toast("The consultation has ended");
        setPhase("ended");
        cleanup();
      });
      socket.on("peer-left", () => toast("The other participant left the call"));
      socket.on("replaced", () => {
        setError("This consultation was opened in another window.");
        setPhase("error");
        cleanup();
      });
    })();

    return () => {
      cancelled = true;
      cleanup();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionLoading, appointmentId, user]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const toggleMic = () => {
    const track = localStreamRef.current?.getAudioTracks()[0];
    if (track) { track.enabled = !track.enabled; setMicOn(track.enabled); }
  };
  const toggleCam = () => {
    const track = localStreamRef.current?.getVideoTracks()[0];
    if (track) { track.enabled = !track.enabled; setCamOn(track.enabled); }
  };

  const sendChat = (e) => {
    e.preventDefault();
    const text = chatInput.trim();
    if (!text) return;
    socketRef.current?.emit("chat-message", { text });
    setMessages((m) => [...m, { from: role, text, at: new Date().toISOString(), self: true }]);
    setChatInput("");
  };

  const endCall = () => {
    socketRef.current?.emit("end-call");
    setPhase("ended");
    cleanup();
  };

  const saveNotes = async () => {
    if (!notes.trim()) return;
    setSavingNotes(true);
    try {
      await apiClient.post(`/v1/consultations/${appointmentId}/quick-note`, { note: notes.trim() });
      toast.success("Added to the consultation note");
      setNotes("");
      await notesDraft.markSaved("");
    } catch (err) {
      toast.error(errorMessage(err) || "Failed to save note");
    } finally {
      setSavingNotes(false);
    }
  };

  // Notes live above the call phases (F-FE-5): a dropped call, a reconnect or the end of the
  // call never unmounts them, so nothing typed is lost.
  const notesPanel = role === "doctor" && (
    <div className="bg-gray-900 rounded-2xl p-3">
      <label htmlFor="consult-notes" className="block text-xs font-semibold text-gray-300 mb-2">CONSULTATION NOTES</label>
      {notesDraft.restored && (
        <div role="alert" className="mb-2 rounded-lg bg-amber-100 p-2 text-xs text-amber-950">
          Unsaved notes from earlier in this session were kept on this device.
          <div className="mt-1 flex gap-2">
            <button
              type="button"
              className="rounded bg-amber-700 px-2 py-1 font-semibold text-white"
              onClick={() => {
                setNotes(notesDraft.restored.value);
                notesDraft.dismissRestored();
              }}
            >
              Restore them
            </button>
            <button type="button" className="rounded border border-amber-700 px-2 py-1" onClick={() => void notesDraft.discardRestored()}>
              Discard
            </button>
          </div>
        </div>
      )}
      <textarea
        id="consult-notes"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        rows={4}
        placeholder="Clinical notes for this consultation…"
        className="w-full bg-gray-800 rounded-lg p-2 text-sm outline-none resize-none"
      />
      <div className="flex gap-2 mt-2">
        <button
          onClick={saveNotes}
          disabled={savingNotes || !notes.trim()}
          className="flex-1 px-3 py-2 bg-teal-600 disabled:opacity-40 rounded-lg text-sm font-medium"
        >
          {savingNotes ? "Saving…" : "Save note"}
        </button>
        <button
          onClick={() => setRxOpen(true)}
          disabled={!pinned}
          className="flex-1 px-3 py-2 bg-indigo-600 disabled:opacity-40 rounded-lg text-sm font-medium"
        >
          {pinned ? `Prescribe for ${pinned.fullName}` : "Prescribe"}
        </button>
      </div>
    </div>
  );

  return (
    <>
      <Head><title>Online Consultation — MediVault</title></Head>
      {/* A dark screen: the 400 shades are remapped darker for white backgrounds (DECISIONS 2026-10-06), so text here uses 300. */}
      <div className="min-h-screen bg-gray-950 text-white flex flex-col">
        <div className="px-4 py-3 border-b border-gray-800 flex items-center justify-between">
          <p className="font-semibold">MediVault Teleconsultation</p>
          <p className="text-xs text-gray-300">Appointment: {appointmentId}</p>
        </div>
        {pinned && <PatientBannerView patient={pinned} className="sticky top-0 z-20" />}
        {pinned && rxOpen && (
          <Drawer
            open={rxOpen}
            onOpenChange={setRxOpen}
            title={`Prescription for ${pinned.fullName}`}
            header={<PatientBannerView patient={pinned} />}
          >
            <DoctorPrescribeMedicine pinnedPatient={pinned} appointmentId={appointmentId} />
          </Drawer>
        )}

        <div className="flex-1 flex flex-col lg:flex-row gap-3 p-3 min-h-0">
          <div className="flex-1 flex flex-col min-h-0">
            {phase === "connecting" && (
              <div className="flex-1 flex items-center justify-center text-gray-300">Connecting…</div>
            )}

            {phase === "error" && (
              <div className="flex-1 flex flex-col items-center justify-center gap-3 px-4 text-center">
                <p className="text-red-300 font-medium">{error}</p>
                <button onClick={() => router.back()} className="px-4 py-2 bg-gray-800 rounded-lg text-sm">
                  Go back
                </button>
              </div>
            )}

            {phase === "waiting" && (
              <div className="flex-1 flex flex-col items-center justify-center gap-4 px-4 text-center">
                {role === "doctor" ? (
                  <>
                    <p className="text-lg">
                      {patientWaiting ? "Your patient is in the waiting room." : "Waiting for the patient to arrive…"}
                    </p>
                    <button
                      onClick={() => socketRef.current?.emit("admit")}
                      disabled={!patientWaiting}
                      className="flex items-center gap-2 px-6 py-3 bg-teal-600 hover:bg-teal-500 disabled:opacity-40 rounded-xl font-medium"
                    >
                      <FiUserCheck /> Admit patient & start consultation
                    </button>
                  </>
                ) : (
                  <>
                    <div className="animate-pulse text-5xl" aria-hidden="true">🪑</div>
                    <p className="text-lg">You&apos;re in the waiting room.</p>
                    <p className="text-sm text-gray-300">The doctor will admit you shortly. Keep this page open.</p>
                  </>
                )}
              </div>
            )}

            {phase === "ended" && (
              <div className="flex-1 flex flex-col items-center justify-center gap-3">
                <p className="text-lg">Consultation ended.</p>
                <button
                  onClick={() => router.push(role === "doctor" ? "/doctor/appointments" : "/patient/appointments")}
                  className="px-4 py-2 bg-teal-600 rounded-lg text-sm"
                >
                  Back to appointments
                </button>
              </div>
            )}

            {phase === "in_call" && (
              <div className="flex-1 relative rounded-2xl overflow-hidden bg-black min-h-[300px]">
                <video ref={remoteVideoRef} autoPlay playsInline className="w-full h-full object-cover" />
                {!audioOnly && (
                  <video
                    ref={localVideoRef} autoPlay playsInline muted
                    className="absolute bottom-3 right-3 w-32 sm:w-44 rounded-xl border border-gray-700 shadow-lg"
                  />
                )}
                {audioOnly && (
                  <p className="absolute top-3 left-3 text-xs bg-gray-800 rounded-lg px-2 py-1">Audio only</p>
                )}
                {unstable && (
                  <div role="status" className="absolute top-3 right-3 flex items-center gap-2 bg-amber-600 rounded-lg px-3 py-1.5 text-sm">
                    Connection unstable
                    <button
                      onClick={() => void startWebRTC()}
                      className="flex items-center gap-1 underline"
                      aria-label="Reconnect the call"
                    >
                      <FiRefreshCw /> Reconnect
                    </button>
                  </div>
                )}
                <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-3">
                  <button onClick={toggleMic} aria-label={micOn ? "Mute microphone" : "Unmute microphone"} className={`p-3 rounded-full ${micOn ? "bg-gray-700" : "bg-red-600"}`}>
                    {micOn ? <FiMic /> : <FiMicOff />}
                  </button>
                  {!audioOnly && (
                    <button onClick={toggleCam} aria-label={camOn ? "Turn camera off" : "Turn camera on"} className={`p-3 rounded-full ${camOn ? "bg-gray-700" : "bg-red-600"}`}>
                      {camOn ? <FiVideo /> : <FiVideoOff />}
                    </button>
                  )}
                  <button onClick={endCall} aria-label="End consultation" className="p-3 rounded-full bg-red-600">
                    <FiPhoneOff />
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Side panel: chat while in the call; notes for the doctor in every phase */}
          {(phase === "in_call" || role === "doctor") && (
            <div className="w-full lg:w-80 flex flex-col gap-3 min-h-0">
              {phase === "in_call" && (
                <div className="flex-1 flex flex-col bg-gray-900 rounded-2xl p-3 min-h-[200px]">
                  <p className="text-xs font-semibold text-gray-300 mb-2">IN-CALL CHAT</p>
                  <div className="flex-1 overflow-y-auto space-y-2 text-sm">
                    {messages.map((m, i) => (
                      <div key={i} className={`max-w-[85%] px-3 py-1.5 rounded-xl ${m.self ? "ml-auto bg-teal-700" : "bg-gray-800"}`}>
                        {m.text}
                      </div>
                    ))}
                    <div ref={chatEndRef} />
                  </div>
                  <form onSubmit={sendChat} className="mt-2 flex gap-2">
                    <input
                      aria-label="Chat message"
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      placeholder="Type a message…"
                      className="flex-1 bg-gray-800 rounded-lg px-3 py-2 text-sm outline-none"
                    />
                    <button type="submit" aria-label="Send message" className="p-2 bg-teal-600 rounded-lg"><FiSend /></button>
                  </form>
                </div>
              )}
              {notesPanel}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
