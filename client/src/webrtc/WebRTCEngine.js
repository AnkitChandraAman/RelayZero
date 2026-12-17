const DEFAULT_ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

export class WebRTCEngine extends EventTarget {
  constructor(signaling, isSender, iceServers = DEFAULT_ICE_SERVERS) {
    super();
    this.signaling = signaling;
    this.isSender = isSender;
    this.pc = new RTCPeerConnection({ iceServers });
    this.channel = null;
    this.pendingCandidates = [];
    this.remoteDescSet = false;

    this._bindPeerEvents();
    this._bindSignalingEvents();
  }

  _bindPeerEvents() {
    this.pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.signaling.sendSignal("ice-candidate", event.candidate);
      }
    };

    this.pc.onconnectionstatechange = () => {
      this.dispatchEvent(
        new CustomEvent("connection-state", { detail: this.pc.connectionState })
      );
    };

    if (!this.isSender) {
      this.pc.ondatachannel = (event) => {
        this._setupDataChannel(event.channel);
      };
    }
  }

  _bindSignalingEvents() {
    this.signaling.addEventListener("signal", async (e) => {
      const { signalType, payload } = e.detail;

      if (signalType === "offer" && !this.isSender) {
        await this.pc.setRemoteDescription(new RTCSessionDescription(payload));
        this.remoteDescSet = true;
        await this._flushCandidates();

        const answer = await this.pc.createAnswer();
        await this.pc.setLocalDescription(answer);
        this.signaling.sendSignal("answer", answer);
      } else if (signalType === "answer" && this.isSender) {
        await this.pc.setRemoteDescription(new RTCSessionDescription(payload));
        this.remoteDescSet = true;
        await this._flushCandidates();
      } else if (signalType === "ice-candidate") {
        if (this.remoteDescSet) {
          await this.pc.addIceCandidate(new RTCIceCandidate(payload));
        } else {
          this.pendingCandidates.push(payload);
        }
      }
    });
  }

  async _flushCandidates() {
    while (this.pendingCandidates.length > 0) {
      const candidate = this.pendingCandidates.shift();
      await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
    }
  }

  async initiateOffer() {
    if (!this.isSender) return;
    const channel = this.pc.createDataChannel("file-transfer", {
      ordered: true,
    });
    this._setupDataChannel(channel);

    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    this.signaling.sendSignal("offer", offer);
  }

  _setupDataChannel(channel) {
    this.channel = channel;
    this.channel.binaryType = "arraybuffer";

    this.channel.onopen = () => {
      this.dispatchEvent(new CustomEvent("channel-open", { detail: channel }));
    };

    this.channel.onmessage = (event) => {
      this.dispatchEvent(new CustomEvent("message", { detail: event.data }));
    };

    this.channel.onclose = () => {
      this.dispatchEvent(new CustomEvent("channel-close"));
    };
  }

  destroy() {
    if (this.channel) this.channel.close();
    this.pc.close();
  }
}