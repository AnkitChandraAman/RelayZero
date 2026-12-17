import React, { useEffect, useRef, useState } from "react";
import { SignalingClient } from "./signaling/SignalingClient";
import { WebRTCEngine } from "./webrtc/WebRTCEngine";
import { TransferEngine } from "./transfer/TransferEngine";
import { normalizeFileList, scanDataTransferItems } from "./transfer/fileScanner";

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(2)} ${units[i]}`;
}

function formatEta(seconds) {
  if (seconds == null || !isFinite(seconds)) return "--";
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.ceil(seconds % 60);
  return `${mins}m ${secs}s`;
}

export default function App() {
  const [status, setStatus] = useState("Initializing...");
  const [shareUrl, setShareUrl] = useState("");
  const [copied, setCopied] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState([]);
  const [incomingManifest, setIncomingManifest] = useState(null);
  const [transferStarted, setTransferStarted] = useState(false);
  const [progress, setProgress] = useState({
    transferred: 0,
    total: 0,
    speedBps: 0,
    etaSeconds: null,
  });

  const signalingRef = useRef(null);
  const rtcRef = useRef(null);
  const transferRef = useRef(null);
  const filesRef = useRef([]);

  const params = new URLSearchParams(window.location.search);
  const roomParam = params.get("room");
  const isSender = !roomParam;

  useEffect(() => {
    const signaling = new SignalingClient();
    signalingRef.current = signaling;

    async function init() {
      await signaling.connect();

      let iceServers;
      try {
        const iceRes = await fetch("/api/ice-servers");
        const data = await iceRes.json();
        iceServers = data.iceServers;
      } catch {
        // Falls back to default Google STUN servers inside WebRTCEngine
      }

      const rtc = new WebRTCEngine(signaling, isSender, iceServers);
      rtcRef.current = rtc;

      rtc.addEventListener("connection-state", (e) => {
        if (e.detail === "failed") {
          setStatus("Connection failed — peers may be behind a strict firewall/NAT.");
        }
      });

      rtc.addEventListener("channel-open", (e) => {
        setStatus("P2P DataChannel connected");
        const engine = new TransferEngine(e.detail);
        transferRef.current = engine;

        engine.addEventListener("manifest", (ev) => {
          setTransferStarted(false);
          setIncomingManifest(ev.detail);
          setStatus("Incoming transfer ready");
        });

        engine.addEventListener("started", (ev) => {
          setTransferStarted(true);
          setStatus(ev.detail);
        });

        engine.addEventListener("progress", (ev) => {
          setProgress(ev.detail);
        });

        engine.addEventListener("progress", (ev) => {
        setProgress(ev.detail);
        setTransferStarted(true);
        setStatus((prev) =>
          prev === "Manifest sent. Waiting for receiver..." ||
          prev === "Incoming transfer ready"
            ? isSender
              ? "Sending..."
              : "Receiving..."
            : prev
        );
      });
        engine.addEventListener("complete", () => {
          setStatus("Transfer complete!");
        });

        engine.addEventListener("rejected", () => {
          setTransferStarted(false);
          setStatus("Receiver declined the transfer.");
        });

        if (isSender && filesRef.current.length > 0) {
          engine.sendManifest(filesRef.current);
          setStatus("Manifest sent. Waiting for receiver...");
        }
      });

      signaling.addEventListener("room-created", (e) => {
        setShareUrl(e.detail.shareUrl);
        setStatus("Room ready. Share link with receiver.");
      });

      signaling.addEventListener("peer-joined", () => {
        setStatus("Peer joined. Negotiating WebRTC...");
        rtc.initiateOffer();
      });

      signaling.addEventListener("room-joined", () => {
        setStatus("Joined room. Waiting for WebRTC offer...");
      });

      signaling.addEventListener("peer-disconnected", () => {
        setStatus("Peer disconnected.");
      });

      signaling.addEventListener("error", (e) => {
        setStatus(`Error: ${e.detail.message}`);
      });

      if (isSender) {
        signaling.createRoom();
      } else {
        signaling.joinRoom(roomParam);
      }
    }

    init();
    return () => {
      rtcRef.current?.destroy();
      signalingRef.current?.close();
    };
  }, [isSender, roomParam]);

  const handleFilesChosen = (scanned) => {
    setTransferStarted(false);
    filesRef.current = scanned;
    setSelectedFiles(scanned);
    if (transferRef.current) {
      transferRef.current.sendManifest(scanned);
      setStatus("Manifest sent. Waiting for receiver...");
    }
  };

  const handleDrop = async (e) => {
    e.preventDefault();
    setIsDragging(false);
    if (!isSender) return;
    const scanned = await scanDataTransferItems(e.dataTransfer.items);
    handleFilesChosen(scanned);
  };

  const handleCopy = async () => {
    if (!shareUrl) return;
    await navigator.clipboard.writeText(shareUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const pct =
    progress.total > 0
      ? Math.min(100, Math.round((progress.transferred / progress.total) * 100))
      : 0;

  return (
    <div style={styles.page}>
      <div style={styles.card}>
        <div style={styles.header}>
          <div style={styles.brandRow}>
            <span style={styles.dot} />
            <h1 style={styles.title}>RelayZero</h1>
          </div>
          <span style={styles.roleBadge}>
            {isSender ? "SENDER" : "RECEIVER"}
          </span>
        </div>

        <p style={styles.subtitle}>
          Direct peer-to-peer file &amp; folder transfer. Zero server storage.
        </p>

        <div style={styles.statusBox}>
          <span style={styles.statusLabel}>Status</span>
          <span style={styles.statusText}>{status}</span>
        </div>

        {isSender && shareUrl && (
          <div style={styles.section}>
            <label style={styles.label}>Share this link</label>
            <div style={styles.copyRow}>
              <input
                readOnly
                value={shareUrl}
                style={styles.input}
                onFocus={(e) => e.target.select()}
              />
              <button onClick={handleCopy} style={styles.secondaryBtn}>
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
          </div>
        )}

        {isSender && (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            style={{
              ...styles.dropzone,
              borderColor: isDragging ? "#3b82f6" : "#27272a",
              backgroundColor: isDragging ? "#17255433" : "#18181b",
            }}
          >
            <p style={styles.dropTitle}>Drag &amp; drop files or folders here</p>
            <div style={styles.pickerRow}>
              <label style={styles.primaryBtn}>
                Choose Files
                <input
                  type="file"
                  multiple
                  style={{ display: "none" }}
                  onChange={(e) =>
                    handleFilesChosen(normalizeFileList(e.target.files))
                  }
                />
              </label>
              <label style={styles.secondaryBtn}>
                Choose Folder
                <input
                  type="file"
                  webkitdirectory=""
                  multiple
                  style={{ display: "none" }}
                  onChange={(e) =>
                    handleFilesChosen(normalizeFileList(e.target.files))
                  }
                />
              </label>
            </div>

            {selectedFiles.length > 0 && (
              <p style={styles.selectedInfo}>
                Selected <strong>{selectedFiles.length}</strong> file(s) &bull;{" "}
                {formatBytes(
                  selectedFiles.reduce((s, f) => s + f.file.size, 0)
                )}
              </p>
            )}
          </div>
        )}

        {!isSender && incomingManifest && (
          <div style={styles.manifestBox}>
            <div style={styles.manifestHeader}>
              <h3 style={styles.manifestTitle}>
                Incoming Files ({incomingManifest.files.length})
              </h3>
              <span style={styles.manifestSize}>
                {formatBytes(incomingManifest.totalBytes)}
              </span>
            </div>

            <ul style={styles.fileList}>
              {incomingManifest.files.slice(0, 5).map((f) => (
                <li key={f.id} style={styles.fileItem}>
                  <span style={styles.fileName}>{f.relativePath}</span>
                  <span style={styles.fileSize}>{formatBytes(f.size)}</span>
                </li>
              ))}
              {incomingManifest.files.length > 5 && (
                <li style={styles.moreFiles}>
                  ...and {incomingManifest.files.length - 5} more file(s)
                </li>
              )}
            </ul>

            {!transferStarted && (
              <div style={styles.actionRow}>
                <button
                  style={styles.primaryBtn}
                  onClick={() => {
                    setTransferStarted(true);
                    transferRef.current?.acceptTransfer();
                  }}
                >
                  Accept &amp; Save to Disk
                </button>
                <button
                  style={styles.dangerBtn}
                  onClick={() => {
                    setIncomingManifest(null);
                    setStatus("Transfer declined.");
                    transferRef.current?.rejectTransfer();
                  }}
                >
                  Decline
                </button>
              </div>
            )}
          </div>
        )}

        {progress.total > 0 && (
          <div style={styles.progressSection}>
            <div style={styles.progressTrack}>
              <div
                style={{
                  ...styles.progressFill,
                  width: `${pct}%`,
                }}
              />
            </div>
            <div style={styles.progressMeta}>
              <span>
                <strong>{pct}%</strong> ({formatBytes(progress.transferred)} /{" "}
                {formatBytes(progress.total)})
              </span>
              <span>
                {formatBytes(progress.speedBps)}/s &bull; ETA:{" "}
                {formatEta(progress.etaSeconds)}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const styles = {
  page: {
    minHeight: "100vh",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "24px 16px",
    backgroundColor: "#09090b",
    color: "#f4f4f5",
  },
  card: {
    width: "100%",
    maxWidth: 560,
    backgroundColor: "#111114",
    border: "1px solid #27272a",
    borderRadius: 16,
    padding: 28,
    boxShadow: "0 20px 50px rgba(0, 0, 0, 0.55)",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
  },
  brandRow: {
    display: "flex",
    alignItems: "center",
    gap: 10,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: "50%",
    backgroundColor: "#3b82f6",
    boxShadow: "0 0 12px #3b82f6",
  },
  title: {
    margin: 0,
    fontSize: 22,
    fontWeight: 700,
    letterSpacing: "-0.02em",
    color: "#fafafa",
  },
  roleBadge: {
    fontSize: 11,
    fontWeight: 600,
    letterSpacing: "0.06em",
    color: "#93c5fd",
    backgroundColor: "#172554",
    border: "1px solid #1e3a8a",
    padding: "4px 10px",
    borderRadius: 999,
  },
  subtitle: {
    margin: "8px 0 20px",
    fontSize: 13,
    color: "#a1a1aa",
  },
  statusBox: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    padding: "10px 14px",
    backgroundColor: "#18181b",
    border: "1px solid #27272a",
    borderRadius: 10,
    fontSize: 13,
    marginBottom: 18,
  },
  statusLabel: {
    color: "#71717a",
    fontWeight: 500,
  },
  statusText: {
    color: "#e4e4e7",
    fontWeight: 500,
    textAlign: "right",
  },
  section: {
    marginBottom: 18,
  },
  label: {
    display: "block",
    fontSize: 12,
    color: "#a1a1aa",
    marginBottom: 6,
  },
  copyRow: {
    display: "flex",
    gap: 8,
  },
  input: {
    flex: 1,
    padding: "9px 12px",
    fontSize: 13,
    color: "#e4e4e7",
    backgroundColor: "#18181b",
    border: "1px solid #27272a",
    borderRadius: 8,
    outline: "none",
  },
  dropzone: {
    marginTop: 8,
    padding: "30px 20px",
    border: "1.5px dashed #27272a",
    borderRadius: 12,
    textAlign: "center",
    transition: "all 0.15s ease",
  },
  dropTitle: {
    margin: "0 0 16px",
    fontSize: 14,
    color: "#d4d4d8",
  },
  pickerRow: {
    display: "flex",
    justifyContent: "center",
    gap: 10,
    flexWrap: "wrap",
  },
  selectedInfo: {
    margin: "16px 0 0",
    fontSize: 13,
    color: "#93c5fd",
  },
  primaryBtn: {
    display: "inline-block",
    cursor: "pointer",
    padding: "9px 16px",
    fontSize: 13,
    fontWeight: 600,
    color: "#ffffff",
    backgroundColor: "#2563eb",
    border: "1px solid #3b82f6",
    borderRadius: 8,
  },
  secondaryBtn: {
    display: "inline-block",
    cursor: "pointer",
    padding: "9px 16px",
    fontSize: 13,
    fontWeight: 500,
    color: "#e4e4e7",
    backgroundColor: "#27272a",
    border: "1px solid #3f3f46",
    borderRadius: 8,
  },
  dangerBtn: {
    cursor: "pointer",
    padding: "9px 16px",
    fontSize: 13,
    fontWeight: 500,
    color: "#fca5a5",
    backgroundColor: "#450a0a",
    border: "1px solid #7f1d1d",
    borderRadius: 8,
  },
  manifestBox: {
    marginTop: 12,
    padding: 16,
    backgroundColor: "#18181b",
    border: "1px solid #27272a",
    borderRadius: 12,
  },
  manifestHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 12,
  },
  manifestTitle: {
    margin: 0,
    fontSize: 15,
    fontWeight: 600,
    color: "#fafafa",
  },
  manifestSize: {
    fontSize: 13,
    color: "#93c5fd",
    fontWeight: 600,
  },
  fileList: {
    listStyle: "none",
    padding: 0,
    margin: "0 0 16px",
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  fileItem: {
    display: "flex",
    justifyContent: "space-between",
    gap: 12,
    fontSize: 12,
    color: "#d4d4d8",
    padding: "6px 10px",
    backgroundColor: "#09090b",
    borderRadius: 6,
  },
  fileName: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  fileSize: {
    color: "#71717a",
    flexShrink: 0,
  },
  moreFiles: {
    fontSize: 12,
    color: "#71717a",
    padding: "2px 10px",
  },
  actionRow: {
    display: "flex",
    gap: 10,
  },
  progressSection: {
    marginTop: 22,
  },
  progressTrack: {
    width: "100%",
    height: 10,
    backgroundColor: "#27272a",
    borderRadius: 999,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    backgroundColor: "#3b82f6",
    borderRadius: 999,
    transition: "width 0.2s ease",
  },
  progressMeta: {
    display: "flex",
    justifyContent: "space-between",
    marginTop: 8,
    fontSize: 12,
    color: "#a1a1aa",
  },
};