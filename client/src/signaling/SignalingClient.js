export class SignalingClient extends EventTarget {
  constructor() {
    super();
    this.ws = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      // In dev, Vite runs on 5173 while backend is on 3000
      const host = import.meta.env.DEV
        ? `${window.location.hostname}:3000`
        : window.location.host;

      this.ws = new WebSocket(`${protocol}//${host}`);

      this.ws.onopen = () => resolve();
      this.ws.onerror = (err) => reject(err);

      this.ws.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        this.dispatchEvent(new CustomEvent(msg.type, { detail: msg }));
      };

      this.ws.onclose = () => {
        this.dispatchEvent(new CustomEvent("disconnected"));
      };
    });
  }

  createRoom() {
    this.send({ type: "create-room" });
  }

  joinRoom(roomCode) {
    this.send({ type: "join-room", roomCode });
  }

  sendSignal(signalType, payload) {
    this.send({ type: "signal", signalType, payload });
  }

  send(data) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
    }
  }

  close() {
    if (this.ws) this.ws.close();
  }
}