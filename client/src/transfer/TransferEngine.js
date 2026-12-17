import { Zip, ZipPassThrough } from "fflate";

const READ_BLOCK_SIZE = 2 * 1024 * 1024;
const CHUNK_SIZE = 256 * 1024;
const HIGH_WATER_MARK = 8 * 1024 * 1024;
const LOW_WATER_MARK = 2 * 1024 * 1024; 

export class TransferEngine extends EventTarget {
  constructor(channel) {
    super();
    this.channel = channel;
    this.channel.bufferedAmountLowThreshold = LOW_WATER_MARK;
    this.dispatchEvent(new CustomEvent("started", { detail: "Sending..." }));

    this.filesToSend = [];
    this.manifest = null;


    this.transferStartTime = 0;
    this.lastSpeedTime = 0;
    this.lastSpeedBytes = 0;
    this.currentSpeedBps = 0;
    
    // Receiver write batching (2 MB buffer)
    this.writeBuffer = [];
    this.writeBufferBytes = 0;
    this.WRITE_BATCH_SIZE = 2 * 1024 * 1024; // 2 MB
    // Receiver state
    this.writableStream = null;
    this.fallbackChunks = [];
    this.zipStream = null;
    this.currentZipEntry = null;
    this.isMultiFile = false;
    this.bytesReceived = 0;

    this.channel.onmessage = (e) => this._handleMessage(e.data);
  }

  // ==========================
  // SENDER METHODS
  // ==========================

  sendManifest(scannedFiles) {
    this.filesToSend = scannedFiles;
    const filesMeta = scannedFiles.map((item, idx) => ({
      id: idx,
      name: item.file.name,
      size: item.file.size,
      mime: item.file.type || "application/octet-stream",
      relativePath: item.relativePath,
    }));

    const totalBytes = filesMeta.reduce((sum, f) => sum + f.size, 0);
    this._sendControl({
      type: "MANIFEST",
      files: filesMeta,
      totalBytes,
    });
  }

  async _startSendingFiles() {
    this.transferStartTime = 0;
    this.lastSpeedTime = 0;
    this.lastSpeedBytes = 0;
    this.currentSpeedBps = 0;
    let totalSent = 0;
    const totalBytes = this.filesToSend.reduce((s, f) => s + f.file.size, 0);

    for (let i = 0; i < this.filesToSend.length; i++) {
      const { file, relativePath } = this.filesToSend[i];
      this._sendControl({
        type: "FILE_START",
        id: i,
        name: file.name,
        relativePath,
        size: file.size,
      });

      // let offset = 0;
      // while (offset < file.size) {
      //   // Backpressure check before reading next slice from disk
      //   if (this.channel.bufferedAmount > HIGH_WATER_MARK) {
      //     await this._waitForBufferDrain();
      //   }

      //   const slice = file.slice(offset, offset + CHUNK_SIZE);
      //   const buffer = await slice.arrayBuffer();
      //   this.channel.send(buffer);

      //   offset += buffer.byteLength;
      //   totalSent += buffer.byteLength;

      //   this._emitProgress(totalSent, totalBytes, relativePath);
      // }
      let offset = 0;
      while (offset < file.size) {
        const blockSlice = file.slice(offset, offset + READ_BLOCK_SIZE);
        const blockBuffer = await blockSlice.arrayBuffer();

        for (let pos = 0; pos < blockBuffer.byteLength; pos += CHUNK_SIZE) {
          if (this.channel.bufferedAmount > HIGH_WATER_MARK) {
            await this._waitForBufferDrain();
          }
          const chunk = blockBuffer.slice(pos, pos + CHUNK_SIZE);
          this.channel.send(chunk);
        }

        offset += blockBuffer.byteLength;
        totalSent += blockBuffer.byteLength;
        this._emitProgress(totalSent, totalBytes, relativePath);
      }

      this._sendControl({ type: "FILE_END", id: i });
    }

    this._sendControl({ type: "TRANSFER_COMPLETE" });
    this.dispatchEvent(new CustomEvent("complete"));
  }

  _waitForBufferDrain() {
    return new Promise((resolve) => {
      const onLow = () => {
        this.channel.removeEventListener("bufferedamountlow", onLow);
        resolve();
      };
      this.channel.addEventListener("bufferedamountlow", onLow);
    });
  }

  // ==========================
  // RECEIVER METHODS
  // ==========================

  /**
   * Must be invoked directly inside a user click handler so showSaveFilePicker()
   * satisfies browser transient user activation requirements.
   */
  async acceptTransfer() {
    if (!this.manifest) return;
    this.transferStartTime = 0;
    this.lastSpeedTime = 0;
    this.lastSpeedBytes = 0;
    this.currentSpeedBps = 0;

    this.isMultiFile = this.manifest.files.length > 1;
    const suggestedName = this.isMultiFile
      ? `transfer-${Date.now()}.zip`
      : this.manifest.files[0].name;

    // 1. Initialize sink (File System Access API or RAM fallback)
    if ("showSaveFilePicker" in window) {
      const handle = await window.showSaveFilePicker({ suggestedName });
      this.writableStream = await handle.createWritable();
    } else {
      this.fallbackChunks = [];
    }

    // 2. If multi-file/folder, initialize streaming ZIP encoder
    if (this.isMultiFile) {
      this.zipStream = new Zip((err, data, final) => {
        if (err) {
          this.dispatchEvent(new CustomEvent("error", { detail: err }));
          return;
        }
        this._writeOutputBytes(data);
        if (final) {
          this._finalizeOutput(suggestedName, "application/zip");
        }
      });
    }

    this.dispatchEvent(new CustomEvent("started", { detail: "Receiving..." }));

    this._sendControl({ type: "ACCEPT" });
  }

  rejectTransfer() {
    this._sendControl({ type: "REJECT" });
  }

  // async _writeOutputBytes(uint8OrBuffer) {
  //   if (this.writableStream) {
  //     await this.writableStream.write(uint8OrBuffer);
  //   } else {
  //     this.fallbackChunks.push(uint8OrBuffer);
  //   }
  // }
  async _writeOutputBytes(uint8OrBuffer) {
    const chunk =
      uint8OrBuffer instanceof Uint8Array
        ? uint8OrBuffer
        : new Uint8Array(uint8OrBuffer);

    if (this.writableStream) {
      this.writeBuffer.push(chunk);
      this.writeBufferBytes += chunk.byteLength;

      if (this.writeBufferBytes >= this.WRITE_BATCH_SIZE) {
        await this._flushWriteBuffer();
      }
    } else {
      this.fallbackChunks.push(chunk);
    }
  }

  // async _flushWriteBuffer() {
  //   if (!this.writableStream || this.writeBuffer.length === 0) return;

  //   // Combine all buffered chunks into one single contiguous Uint8Array
  //   const merged = new Uint8Array(this.writeBufferBytes);
  //   let offset = 0;
  //   for (const part of this.writeBuffer) {
  //     merged.set(part, offset);
  //     offset += part.byteLength;
  //   }

  //   this.writeBuffer = [];
  //   this.writeBufferBytes = 0;

  //   await this.writableStream.write(merged);
  // }

  async _flushWriteBuffer() {
    if (!this.writableStream || this.writeBuffer.length === 0) return;

    const merged = new Uint8Array(this.writeBufferBytes);
    let offset = 0;
    for (const part of this.writeBuffer) {
      merged.set(part, offset);
      offset += part.byteLength;
    }

    this.writeBuffer = [];
    this.writeBufferBytes = 0;

    await this.writableStream.write(merged);
  }

  async _finalizeOutput(fileName, mimeType) {
    if (this.writableStream) {
      await this._flushWriteBuffer(); // Ensure leftover bytes < 2 MB are saved
      await this.writableStream.close();
      this.writableStream = null;
    } else {
      const blob = new Blob(this.fallbackChunks, { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
      this.fallbackChunks = [];
    }
    this.dispatchEvent(new CustomEvent("complete"));
  }


    _emitProgress(transferred, total, currentFile = "") {
    const now = performance.now();

    if (!this.transferStartTime) {
      this.transferStartTime = now;
      this.lastSpeedTime = now;
      this.lastSpeedBytes = transferred;
    }

    const elapsedSinceLast = (now - this.lastSpeedTime) / 1000;
    // Update speed calculation roughly every 300ms for a smooth, readable readout
    if (elapsedSinceLast >= 0.3 || transferred === total) {
      const bytesSinceLast = transferred - this.lastSpeedBytes;
      if (elapsedSinceLast > 0) {
        this.currentSpeedBps = bytesSinceLast / elapsedSinceLast;
      }
      this.lastSpeedTime = now;
      this.lastSpeedBytes = transferred;
    }

    const remainingBytes = Math.max(0, total - transferred);
    const etaSeconds =
      this.currentSpeedBps > 0 ? remainingBytes / this.currentSpeedBps : null;

    this.dispatchEvent(
      new CustomEvent("progress", {
        detail: {
          transferred,
          total,
          currentFile,
          speedBps: this.currentSpeedBps,
          etaSeconds,
        },
      })
    );
  }
  // ==========================
  // PROTOCOL DISPATCHER
  // ==========================

  _sendControl(obj) {
    this.channel.send(JSON.stringify(obj));
  }

  async _handleMessage(data) {
    // Binary payload (ArrayBuffer)
    if (data instanceof ArrayBuffer) {
      const chunk = new Uint8Array(data);
      this.bytesReceived += chunk.byteLength;

      if (this.isMultiFile && this.currentZipEntry) {
        this.currentZipEntry.push(chunk, false);
      } else {
        await this._writeOutputBytes(chunk);
      }

      this._emitProgress(this.bytesReceived, this.manifest?.totalBytes || 0);
      return;
    }

    // JSON Control payload
    const msg = JSON.parse(data);

    switch (msg.type) {
      case "MANIFEST":
        this.manifest = msg;
        this.dispatchEvent(new CustomEvent("manifest", { detail: msg }));
        break;

      case "ACCEPT":
        await this._startSendingFiles();
        break;

      case "REJECT":
        this.dispatchEvent(new CustomEvent("rejected"));
        break;

      case "FILE_START":
        if (this.isMultiFile && this.zipStream) {
          // ZipPassThrough streams raw bytes into the ZIP container without re-compressing
          this.currentZipEntry = new ZipPassThrough(msg.relativePath);
          this.zipStream.add(this.currentZipEntry);
        }
        break;

      case "FILE_END":
        if (this.isMultiFile && this.currentZipEntry) {
          this.currentZipEntry.push(new Uint8Array(0), true);
          this.currentZipEntry = null;
        }
        break;

      case "TRANSFER_COMPLETE":
        if (this.isMultiFile && this.zipStream) {
          this.zipStream.end();
        } else {
          const single = this.manifest.files[0];
          await this._finalizeOutput(single.name, single.mime);
        }
        break;
    }
  }
}