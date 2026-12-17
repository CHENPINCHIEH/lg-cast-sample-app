/**
 * LG TV Custom Chrome Cast Web Sender (CAF Web Sender SDK)
 *
 * Captures Sender-side monotonic deltas (Click-to-Connect Time and End-to-End
 * Click-to-Play Latency) using performance.now(), receives Receiver-side
 * monotonic deltas (Receiver Boot Time, Load-to-Play Latency, Initial Buffer
 * Time, Total Buffer Time & Rebuffer Count) over urn:x-cast:com.example.my_lg_logger,
 * displays all 6 metrics live, pushes to the Dashboard collector (/api/logs)
 * when reachable, and exports a Dashboard-importable JSON benchmark log.
 *
 * Security invariants:
 * - Zero innerHTML / outerHTML / eval / inline handlers.
 * - Strict URL protocol validation (http: / https:) and mixed-content protection.
 */
(function (root) {
  'use strict';

  var MY_LG_CUSTOM_NAMESPACE = 'urn:x-cast:com.example.my_lg_logger';
  var STORAGE_KEY_APP_ID = 'my_lg_sender_app_id';
  var STORAGE_KEY_MEDIA_URL = 'my_lg_sender_media_url';
  var STORAGE_KEY_COLLECTOR_URL = 'my_lg_sender_collector_url';

  function getMonotonicMs() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  function generateRunId(prefix) {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return prefix + '-' + crypto.randomUUID();
    }
    var hex = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
    return prefix + '-' + Date.now().toString(36) + '-' + hex;
  }

  /**
   * Validates media URLs strictly to http: or https: schemes.
   * @param {string} rawUrl
   * @return {string | null}
   */
  function validateHttpUrl(rawUrl) {
    var trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
    if (!trimmed) return null;
    try {
      var parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return null;
      }
      return parsed.href;
    } catch (_err) {
      return null;
    }
  }

  /**
   * Validates collector endpoint URL and enforces HTTPS mixed-content safety.
   * Allows loopback HTTP (127.0.0.1 / localhost) when page is served on HTTP.
   * @param {string} pageProtocol
   * @param {string} rawUrl
   * @return {{ allowed: boolean, isMixedContent: boolean, endpointUrl: string | null, reason: string }}
   */
  function checkMySenderCollectorUrl(pageProtocol, rawUrl) {
    var trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
    if (!trimmed) {
      return {
        allowed: false,
        isMixedContent: false,
        endpointUrl: null,
        reason: 'Collector URL is empty; use Download Benchmark Log (.json) to import into Dashboard.',
      };
    }
    var parsed;
    try {
      parsed = new URL(trimmed);
    } catch (_err) {
      return {
        allowed: false,
        isMixedContent: false,
        endpointUrl: null,
        reason: 'Invalid collector URL format.',
      };
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return {
        allowed: false,
        isMixedContent: false,
        endpointUrl: null,
        reason: 'Only http: or https: collector URLs are supported.',
      };
    }
    var normalizedPage = typeof pageProtocol === 'string' ? pageProtocol.toLowerCase() : '';
    if (normalizedPage === 'https:' && parsed.protocol === 'http:') {
      return {
        allowed: false,
        isMixedContent: true,
        endpointUrl: null,
        reason:
          'Mixed-content blocked: Sender is on HTTPS while collector uses HTTP. Use Download Benchmark Log (.json) and import into Dashboard.',
      };
    }
    var cleanPath = parsed.pathname.replace(/\/+$/, '');
    var endpointPath = cleanPath.endsWith('/api/logs') ? cleanPath : cleanPath + '/api/logs';
    return {
      allowed: true,
      isMixedContent: false,
      endpointUrl: parsed.origin + endpointPath,
      reason: 'OK',
    };
  }

  /**
   * Monotonic Sender + Receiver 6-metric aggregator (never subtracts cross-device clocks).
   */
  function MySenderBenchmarkTracker(sessionId) {
    this.reset(sessionId);
  }

  MySenderBenchmarkTracker.prototype.reset = function (sessionId) {
    this.sessionId = sessionId || generateRunId('lg-sender');
    this.stage = 'IDLE';
    this.launchMode = 'unknown';
    this.routeSelectedMonoMs = null;
    this.pickerClickedMonoMs = null;
    this.sessionConnectedMonoMs = null;
    this.firstPlayingMonoMs = null;
    this.clickToConnectMs = null;
    this.clickToPlayMs = null;
    this.receiverBootMs = null;
    this.loadToPlayMs = null;
    this.initialBufferMs = null;
    this.totalBufferMs = 0;
    this.rebufferCount = 0;
    this.bufferingCount = 0;
    this.errorCount = 0;
    this.capabilities = { isHdrSupported: undefined, isDvSupported: undefined };
    this.userAgent = '';
    this.contentId = '';
    this.entries = [];
  };

  MySenderBenchmarkTracker.prototype.markPickerClicked = function (monoNowMs) {
    var ts = typeof monoNowMs === 'number' ? monoNowMs : getMonotonicMs();
    this.pickerClickedMonoMs = ts;
  };

  MySenderBenchmarkTracker.prototype.markRouteSelected = function (monoNowMs) {
    var ts = typeof monoNowMs === 'number' ? monoNowMs : getMonotonicMs();
    this.routeSelectedMonoMs = ts;
    this.sessionConnectedMonoMs = null;
    this.firstPlayingMonoMs = null;
    this.clickToConnectMs = null;
    this.clickToPlayMs = null;
    this.stage = 'SESSION_STARTING';
  };

  MySenderBenchmarkTracker.prototype.markSessionConnected = function (monoNowMs, isWarmResumed) {
    var ts = typeof monoNowMs === 'number' ? monoNowMs : getMonotonicMs();
    this.sessionConnectedMonoMs = ts;
    this.launchMode = isWarmResumed ? 'warm' : 'cold';
    this.stage = isWarmResumed ? 'SESSION_RESUMED' : 'SESSION_STARTED';
    var startMono =
      this.routeSelectedMonoMs !== null ? this.routeSelectedMonoMs : this.pickerClickedMonoMs;
    if (startMono !== null) {
      this.clickToConnectMs = Math.round(Math.max(0, ts - startMono));
    }
    return this.clickToConnectMs;
  };

  MySenderBenchmarkTracker.prototype.markFirstPlaying = function (monoNowMs) {
    if (this.firstPlayingMonoMs !== null) {
      return null;
    }
    var ts = typeof monoNowMs === 'number' ? monoNowMs : getMonotonicMs();
    this.firstPlayingMonoMs = ts;
    this.stage = 'PLAYING';
    var startMono =
      this.routeSelectedMonoMs !== null
        ? this.routeSelectedMonoMs
        : this.pickerClickedMonoMs !== null
          ? this.pickerClickedMonoMs
          : this.sessionConnectedMonoMs;
    if (startMono !== null) {
      this.clickToPlayMs = Math.round(Math.max(0, ts - startMono));
    }
    return this.clickToPlayMs;
  };

  MySenderBenchmarkTracker.prototype.applyReceiverMetrics = function (payload) {
    if (!payload || typeof payload !== 'object') return;
    if (typeof payload.sessionId === 'string' && payload.sessionId.trim().length > 0) {
      var nextSessionId = payload.sessionId.trim();
      if (this.sessionId !== nextSessionId) {
        // Align prior sender entries in the same run onto the receiver's canonical sessionId
        // so the Dashboard merges Sender + Receiver metrics into one unified session row.
        for (var i = 0; i < this.entries.length; i += 1) {
          this.entries[i].sessionId = nextSessionId;
        }
        this.sessionId = nextSessionId;
      }
    }
    if (typeof payload.stage === 'string' && payload.stage) {
      this.stage = payload.stage;
    }
    if (typeof payload.receiverBootMs === 'number' && payload.receiverBootMs >= 0) {
      this.receiverBootMs = Math.round(payload.receiverBootMs);
    }
    if (typeof payload.loadToPlayMs === 'number' && payload.loadToPlayMs >= 0) {
      this.loadToPlayMs = Math.round(payload.loadToPlayMs);
    }
    if (typeof payload.initialBufferMs === 'number' && payload.initialBufferMs >= 0) {
      this.initialBufferMs = Math.round(payload.initialBufferMs);
    }
    if (typeof payload.totalBufferMs === 'number' && payload.totalBufferMs >= 0) {
      this.totalBufferMs = Math.round(payload.totalBufferMs);
    }
    if (typeof payload.rebufferCount === 'number' && payload.rebufferCount >= 0) {
      this.rebufferCount = Math.trunc(payload.rebufferCount);
    }
    if (typeof payload.bufferingCount === 'number' && payload.bufferingCount >= 0) {
      this.bufferingCount = Math.trunc(payload.bufferingCount);
    }
    if (typeof payload.errorCount === 'number' && payload.errorCount >= 0) {
      this.errorCount = Math.trunc(payload.errorCount);
    }
    if (typeof payload.userAgent === 'string' && payload.userAgent) {
      this.userAgent = payload.userAgent;
    }
    if (typeof payload.contentId === 'string' && payload.contentId) {
      this.contentId = payload.contentId;
    }
    if (payload.capabilities && typeof payload.capabilities === 'object') {
      if (typeof payload.capabilities.isHdrSupported === 'boolean') {
        this.capabilities.isHdrSupported = payload.capabilities.isHdrSupported;
      }
      if (typeof payload.capabilities.isDvSupported === 'boolean') {
        this.capabilities.isDvSupported = payload.capabilities.isDvSupported;
      }
    }
  };

  MySenderBenchmarkTracker.prototype.recordLogEntry = function (fields) {
    var nowMs = Date.now();
    var entry = {
      id: generateRunId('snd'),
      timestamp: new Date(nowMs).toISOString(),
      timestampMs: nowMs,
      sessionId: this.sessionId,
      level: fields.level || 'INFO',
      tag: fields.tag || 'MY_LG_SENDER',
      eventType: fields.eventType || 'SYSTEM',
      message: String(fields.message || ''),
      source: 'receiver_live',
    };
    if (fields.userAgent) entry.userAgent = fields.userAgent;
    if (fields.capabilities) entry.capabilities = fields.capabilities;
    if (fields.clickToConnectMs !== undefined && fields.clickToConnectMs !== null) {
      entry.clickToConnectMs = fields.clickToConnectMs;
    }
    if (fields.receiverBootMs !== undefined && fields.receiverBootMs !== null) {
      entry.receiverBootMs = fields.receiverBootMs;
    }
    if (fields.startupLatencyMs !== undefined && fields.startupLatencyMs !== null) {
      entry.startupLatencyMs = fields.startupLatencyMs;
    }
    if (fields.initialBufferMs !== undefined && fields.initialBufferMs !== null) {
      entry.initialBufferMs = fields.initialBufferMs;
    }
    if (fields.bufferingCount !== undefined) entry.bufferingCount = fields.bufferingCount;
    if (fields.rebufferCount !== undefined) entry.rebufferCount = fields.rebufferCount;
    if (fields.totalBufferingDurationMs !== undefined) {
      entry.totalBufferingDurationMs = fields.totalBufferingDurationMs;
    }
    if (fields.clickToPlayMs !== undefined && fields.clickToPlayMs !== null) {
      entry.clickToPlayMs = fields.clickToPlayMs;
    }
    if (fields.detailedErrorCode !== undefined) entry.detailedErrorCode = fields.detailedErrorCode;
    if (fields.errorReason !== undefined) entry.errorReason = fields.errorReason;
    if (fields.contentId) entry.contentId = fields.contentId;
    if (fields.data) entry.data = fields.data;

    this.entries.push(entry);
    return entry;
  };

  var exported = {
    MY_LG_CUSTOM_NAMESPACE: MY_LG_CUSTOM_NAMESPACE,
    validateHttpUrl: validateHttpUrl,
    checkMySenderCollectorUrl: checkMySenderCollectorUrl,
    MySenderBenchmarkTracker: MySenderBenchmarkTracker,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
    return;
  }

  root.MyChromeSender = exported;

  // Browser runtime controller
  var tracker = new MySenderBenchmarkTracker();
  var castApiAvailable = false;
  var castContextInitialized = false;
  var remotePlayer = null;
  var remotePlayerController = null;
  var attachedSessionObj = null;
  var toastTimer = null;
  var ui = {};

  function formatMs(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '--';
    return Math.round(val) + ' ms';
  }

  function formatTime(iso) {
    var d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '--';
    return (
      String(d.getHours()).padStart(2, '0') +
      ':' +
      String(d.getMinutes()).padStart(2, '0') +
      ':' +
      String(d.getSeconds()).padStart(2, '0') +
      '.' +
      String(d.getMilliseconds()).padStart(3, '0')
    );
  }

  function showToast(message, variant) {
    if (!ui.toast) return;
    ui.toast.textContent = message;
    ui.toast.className =
      'banner ' +
      (variant === 'error' ? 'banner-error' : variant === 'warn' ? 'banner-warn' : 'banner-info');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      ui.toast.classList.add('hidden');
    }, 5000);
  }

  function setPill(pillEl, textEl, statusClass, text) {
    if (!pillEl || !textEl) return;
    pillEl.className = 'status-pill status-' + statusClass;
    textEl.textContent = text;
  }

  function renderMetrics() {
    if (!ui.valClickConnect) return;
    ui.valClickConnect.textContent = formatMs(tracker.clickToConnectMs);
    ui.valReceiverBoot.textContent = formatMs(tracker.receiverBootMs);
    ui.valLoadPlay.textContent = formatMs(tracker.loadToPlayMs);
    ui.valInitBuffer.textContent = formatMs(tracker.initialBufferMs);
    ui.valTotalBuffer.textContent = formatMs(tracker.totalBufferMs);
    ui.valRebufferSub.textContent =
      'Rebuffers: ' + tracker.rebufferCount + ' \u2022 Buffer events: ' + tracker.bufferingCount;
    ui.valClickPlay.textContent = formatMs(tracker.clickToPlayMs);
    ui.stageBadge.textContent = tracker.stage;

    var hdrStr =
      tracker.capabilities.isHdrSupported === true
        ? 'HDR: Yes'
        : tracker.capabilities.isHdrSupported === false
          ? 'HDR: No'
          : 'HDR: ?';
    var dvStr =
      tracker.capabilities.isDvSupported === true
        ? 'DV: Yes'
        : tracker.capabilities.isDvSupported === false
          ? 'DV: No'
          : 'DV: ?';
    ui.runMetaCaption.textContent =
      'Session: ' +
      tracker.sessionId +
      ' \u2022 Launch: ' +
      tracker.launchMode.toUpperCase() +
      ' \u2022 ' +
      hdrStr +
      ', ' +
      dvStr;

    ui.eventCountCaption.textContent = tracker.entries.length + ' events captured in current run';
    renderLogTable();
  }

  function renderLogTable() {
    if (!ui.logTbody) return;
    ui.logTbody.replaceChildren();
    if (tracker.entries.length === 0) {
      var emptyTr = document.createElement('tr');
      var emptyTd = document.createElement('td');
      emptyTd.colSpan = 4;
      emptyTd.className = 'empty-cell';
      emptyTd.textContent = 'Click "Connect & Cast to TV" to start capturing benchmark metrics.';
      emptyTr.appendChild(emptyTd);
      ui.logTbody.appendChild(emptyTr);
      return;
    }

    for (var i = tracker.entries.length - 1; i >= 0; i -= 1) {
      var entry = tracker.entries[i];
      var tr = document.createElement('tr');

      var tdTime = document.createElement('td');
      tdTime.className = 'mono';
      tdTime.textContent = formatTime(entry.timestamp);
      tr.appendChild(tdTime);

      var tdOrigin = document.createElement('td');
      var pill = document.createElement('span');
      var isReceiver = entry.tag === 'MY_LG_LOG';
      pill.className = 'origin-pill ' + (isReceiver ? 'origin-receiver' : 'origin-sender');
      pill.textContent = isReceiver ? 'Receiver' : 'Sender';
      tdOrigin.appendChild(pill);
      tr.appendChild(tdOrigin);

      var tdEvt = document.createElement('td');
      tdEvt.className = 'mono';
      tdEvt.textContent = entry.eventType;
      tr.appendChild(tdEvt);

      var tdMsg = document.createElement('td');
      tdMsg.textContent = entry.message;
      tr.appendChild(tdMsg);

      ui.logTbody.appendChild(tr);
    }
  }

  function pushEntriesToCollector(entriesToSend, showFeedback) {
    if (!Array.isArray(entriesToSend) || entriesToSend.length === 0) {
      if (showFeedback) showToast('No benchmark events captured yet.', 'warn');
      return;
    }
    var rawCollector = ui.inputCollectorUrl ? ui.inputCollectorUrl.value : '';
    var guard = checkMySenderCollectorUrl(window.location.protocol, rawCollector);
    if (!guard.allowed || !guard.endpointUrl) {
      if (showFeedback) showToast(guard.reason, guard.isMixedContent ? 'warn' : 'info');
      return;
    }
    fetch(guard.endpointUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entries: entriesToSend }),
      mode: 'cors',
    })
      .then(function (resp) {
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        if (showFeedback) {
          showToast('Pushed ' + entriesToSend.length + ' benchmark events to Dashboard.', 'info');
        }
      })
      .catch(function (err) {
        if (showFeedback) {
          showToast(
            'Could not reach Dashboard collector (' +
              err.message +
              '). Use "Download Benchmark Log (.json)" instead.',
            'warn'
          );
        }
      });
  }

  function recordAndPush(fields) {
    var entry = tracker.recordLogEntry(fields);
    renderMetrics();
    pushEntriesToCollector([entry], false);
    return entry;
  }

  function onReceiverNamespaceMessage(_namespace, rawMessage) {
    var payload = rawMessage;
    if (typeof rawMessage === 'string') {
      try {
        payload = JSON.parse(rawMessage);
      } catch (_err) {
        return;
      }
    }
    if (!payload || typeof payload !== 'object') return;
    tracker.applyReceiverMetrics(payload);

    var stage = typeof payload.stage === 'string' ? payload.stage : 'SYSTEM';
    var eventType =
      stage === 'READY' || stage === 'TELEMETRY_SYNC'
        ? 'READY'
        : stage === 'LOAD' ||
            stage === 'BUFFERING' ||
            stage === 'PLAYING' ||
            stage === 'MEDIA_FINISHED' ||
            stage === 'ERROR' ||
            stage === 'LOAD_ERROR'
          ? stage
          : 'SYSTEM';

    var detailParts = [];
    if (tracker.receiverBootMs !== null) detailParts.push('boot=' + tracker.receiverBootMs + 'ms');
    if (tracker.loadToPlayMs !== null) detailParts.push('loadToPlay=' + tracker.loadToPlayMs + 'ms');
    if (tracker.initialBufferMs !== null) detailParts.push('initBuf=' + tracker.initialBufferMs + 'ms');
    detailParts.push('totBuf=' + tracker.totalBufferMs + 'ms');
    detailParts.push('rebuffers=' + tracker.rebufferCount);

    recordAndPush({
      tag: 'MY_LG_LOG',
      level: eventType === 'ERROR' || eventType === 'LOAD_ERROR' ? 'ERROR' : 'INFO',
      eventType: eventType,
      message:
        typeof payload.message === 'string' && payload.message
          ? payload.message
          : 'Receiver ' + stage + ' (' + detailParts.join(', ') + ')',
      userAgent: tracker.userAgent || undefined,
      capabilities:
        tracker.capabilities.isHdrSupported !== undefined ||
        tracker.capabilities.isDvSupported !== undefined
          ? {
              isHdrSupported: tracker.capabilities.isHdrSupported,
              isDvSupported: tracker.capabilities.isDvSupported,
            }
          : undefined,
      receiverBootMs: tracker.receiverBootMs,
      startupLatencyMs: tracker.loadToPlayMs,
      initialBufferMs: tracker.initialBufferMs,
      bufferingCount: tracker.bufferingCount,
      rebufferCount: tracker.rebufferCount,
      totalBufferingDurationMs: tracker.totalBufferMs,
      detailedErrorCode:
        typeof payload.detailedErrorCode === 'number' ? payload.detailedErrorCode : undefined,
      errorReason: typeof payload.errorReason === 'string' ? payload.errorReason : undefined,
      contentId: tracker.contentId || undefined,
      data: payload,
    });
  }

  function attachSessionChannel(castSession) {
    if (!castSession || attachedSessionObj === castSession) return;
    attachedSessionObj = castSession;
    try {
      castSession.addMessageListener(MY_LG_CUSTOM_NAMESPACE, onReceiverNamespaceMessage);
      // Immediately request current Receiver telemetry in case READY fired before listener attached.
      castSession.sendMessage(MY_LG_CUSTOM_NAMESPACE, { command: 'GET_TELEMETRY' }).catch(function () {
        // Receiver may not expose custom namespace if running Default Media Receiver.
      });
    } catch (_err) {
      // Ignore if session closed synchronously.
    }
  }

  function loadConfiguredMedia() {
    if (!castApiAvailable || typeof cast === 'undefined' || !cast.framework) {
      showToast('Cast SDK is not available in this browser context.', 'error');
      return;
    }
    var castSession = cast.framework.CastContext.getInstance().getCurrentSession();
    if (!castSession) {
      showToast('Connect to a Cast TV first before loading media.', 'warn');
      return;
    }
    var mediaUrl = validateHttpUrl(ui.inputMediaUrl ? ui.inputMediaUrl.value : '');
    if (!mediaUrl) {
      showToast('Please enter a valid http:// or https:// media URL.', 'error');
      return;
    }
    var contentType = ui.selectContentType ? ui.selectContentType.value : 'video/mp4';

    try {
      localStorage.setItem(STORAGE_KEY_MEDIA_URL, mediaUrl);
    } catch (_err) {
      // Ignore storage errors.
    }

    var mediaInfo = new chrome.cast.media.MediaInfo(mediaUrl, contentType);
    mediaInfo.streamType = chrome.cast.media.StreamType.BUFFERED;
    var request = new chrome.cast.media.LoadRequest(mediaInfo);
    request.autoplay = true;

    recordAndPush({
      tag: 'MY_LG_SENDER',
      eventType: 'SYSTEM',
      message: 'Sender dispatched LOAD request for ' + mediaUrl,
      contentId: mediaUrl,
      data: { senderStage: 'MEDIA_LOAD_SENT', contentType: contentType },
    });

    castSession.loadMedia(request).then(
      function () {
        showToast('Media LOAD accepted by LG TV receiver.', 'info');
      },
      function (errorCode) {
        recordAndPush({
          tag: 'MY_LG_SENDER',
          level: 'ERROR',
          eventType: 'LOAD_ERROR',
          message: 'Sender loadMedia failed: ' + String(errorCode),
          errorReason: String(errorCode),
          detailedErrorCode: 905,
        });
        showToast('Media load failed: ' + String(errorCode), 'error');
      }
    );
  }

  function applyCastOptions(showConfirmation) {
    if (!castApiAvailable || typeof cast === 'undefined' || !cast.framework) {
      if (showConfirmation) {
        showToast('Cast Web Sender SDK is not ready (requires Chrome on HTTPS or localhost).', 'warn');
      }
      return false;
    }
    var appId = ui.inputAppId ? ui.inputAppId.value.trim().toUpperCase() : '';
    if (!appId) {
      if (showConfirmation) {
        showToast('Enter your registered Custom Receiver App ID (e.g. C40D47B3).', 'warn');
      }
      return false;
    }
    if (!/^[A-F0-9]{6,16}$/.test(appId)) {
      showToast('App ID should be an uppercase hex Cast Application ID (e.g. C40D47B3).', 'error');
      return false;
    }

    try {
      localStorage.setItem(STORAGE_KEY_APP_ID, appId);
    } catch (_err) {
      // Ignore storage errors.
    }

    var context = cast.framework.CastContext.getInstance();
    context.setOptions({
      receiverApplicationId: appId,
      autoJoinPolicy: chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED,
    });

    if (!castContextInitialized) {
      castContextInitialized = true;
      context.addEventListener(
        cast.framework.CastContextEventType.SESSION_STATE_CHANGED,
        function (event) {
          var s = event.sessionState;
          if (s === cast.framework.SessionState.SESSION_STARTING) {
            tracker.reset();
            tracker.markRouteSelected(getMonotonicMs());
            setPill(ui.sessionPill, ui.sessionText, 'warn', 'Connecting...');
            recordAndPush({
              tag: 'MY_LG_SENDER',
              eventType: 'SYSTEM',
              message: 'Route selected (SESSION_STARTING) for App ID ' + appId,
              data: { senderStage: 'SESSION_STARTING', appId: appId },
            });
          } else if (
            s === cast.framework.SessionState.SESSION_STARTED ||
            s === cast.framework.SessionState.SESSION_RESUMED
          ) {
            var isWarm = s === cast.framework.SessionState.SESSION_RESUMED;
            var connectMs = tracker.markSessionConnected(getMonotonicMs(), isWarm);
            var castSession = context.getCurrentSession();
            var deviceName =
              castSession && typeof castSession.getCastDevice === 'function' && castSession.getCastDevice()
                ? castSession.getCastDevice().friendlyName
                : 'Cast Device';
            setPill(ui.sessionPill, ui.sessionText, 'ok', 'Connected: ' + deviceName);
            attachSessionChannel(castSession);
            recordAndPush({
              tag: 'MY_LG_SENDER',
              eventType: 'SYSTEM',
              message:
                'Cast session connected to ' +
                deviceName +
                ' (' +
                (isWarm ? 'warm' : 'cold') +
                ', Click-to-Connect: ' +
                formatMs(connectMs) +
                ')',
              clickToConnectMs: connectMs,
              data: {
                senderStage: s,
                launchMode: isWarm ? 'warm' : 'cold',
                deviceName: deviceName,
                appId: appId,
              },
            });
            if (ui.chkAutoLoad && ui.chkAutoLoad.checked) {
              loadConfiguredMedia();
            }
          } else if (s === cast.framework.SessionState.SESSION_START_FAILED) {
            attachedSessionObj = null;
            setPill(ui.sessionPill, ui.sessionText, 'error', 'Start Failed');
            recordAndPush({
              tag: 'MY_LG_SENDER',
              level: 'ERROR',
              eventType: 'ERROR',
              message: 'Session start failed: ' + String(event.errorCode || 'UNKNOWN'),
              errorReason: String(event.errorCode || 'SESSION_START_FAILED'),
              detailedErrorCode: 900,
            });
            showToast('Cast session start failed: ' + String(event.errorCode || 'UNKNOWN'), 'error');
          } else if (s === cast.framework.SessionState.SESSION_ENDED) {
            attachedSessionObj = null;
            setPill(ui.sessionPill, ui.sessionText, 'neutral', 'Disconnected');
            tracker.stage = 'SESSION_ENDED';
            recordAndPush({
              tag: 'MY_LG_SENDER',
              eventType: 'SYSTEM',
              message: 'Cast session ended',
              data: { senderStage: 'SESSION_ENDED' },
            });
          }
        }
      );

      remotePlayer = new cast.framework.RemotePlayer();
      remotePlayerController = new cast.framework.RemotePlayerController(remotePlayer);
      remotePlayerController.addEventListener(
        cast.framework.RemotePlayerEventType.PLAYER_STATE_CHANGED,
        function () {
          var pState = remotePlayer ? remotePlayer.playerState : null;
          if (pState === 'PLAYING') {
            var clickToPlayMs = tracker.markFirstPlaying(getMonotonicMs());
            if (clickToPlayMs !== null) {
              recordAndPush({
                tag: 'MY_LG_SENDER',
                eventType: 'SYSTEM',
                message:
                  'Sender observed first PLAYER_STATE_PLAYING (End-to-End Click-to-Play: ' +
                  clickToPlayMs +
                  ' ms)',
                clickToPlayMs: clickToPlayMs,
                clickToConnectMs: tracker.clickToConnectMs,
                data: {
                  senderStage: 'PLAYBACK_STARTED',
                  playerState: pState,
                  launchMode: tracker.launchMode,
                },
              });
            }
          }
        }
      );
    }

    if (showConfirmation) {
      showToast('Configured Cast Sender for Receiver App ID ' + appId + '.', 'info');
    }
    return true;
  }

  function downloadBenchmarkJson() {
    if (tracker.entries.length === 0) {
      showToast('No benchmark events captured yet to download.', 'warn');
      return;
    }
    var blob = new Blob([JSON.stringify({ entries: tracker.entries }, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    var url = URL.createObjectURL(blob);
    var anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'my-lg-sender-benchmark-' + Date.now() + '.json';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
    showToast(
      'Downloaded ' +
        tracker.entries.length +
        ' events. Upload via Dashboard "Import CaC Tool Log" to view all 6 cards.',
      'info'
    );
  }

  // Register Google Cast Web Sender SDK availability callback immediately (before cast_sender.js runs).
  root['__onGCastApiAvailable'] = function (isAvailable) {
    castApiAvailable = Boolean(isAvailable);
    if (castApiAvailable) {
      setPill(ui.sdkPill, ui.sdkText, 'ok', 'Cast SDK Ready');
      if (ui.inputAppId && ui.inputAppId.value.trim()) {
        applyCastOptions(false);
      }
    } else {
      setPill(ui.sdkPill, ui.sdkText, 'error', 'Cast SDK Unavailable');
    }
  };

  function bootstrapUi() {
    ui = {
      sdkPill: document.getElementById('sdk-status-pill'),
      sdkText: document.getElementById('sdk-status-text'),
      sessionPill: document.getElementById('session-status-pill'),
      sessionText: document.getElementById('session-status-text'),
      secureWarn: document.getElementById('secure-context-warning'),
      toast: document.getElementById('toast-banner'),
      inputAppId: document.getElementById('input-app-id'),
      inputMediaUrl: document.getElementById('input-media-url'),
      selectContentType: document.getElementById('select-content-type'),
      inputCollectorUrl: document.getElementById('input-collector-url'),
      chkAutoLoad: document.getElementById('chk-auto-load'),
      btnApplyAppId: document.getElementById('btn-apply-app-id'),
      btnConnectCast: document.getElementById('btn-connect-cast'),
      btnLoadMedia: document.getElementById('btn-load-media'),
      btnPlayPause: document.getElementById('btn-play-pause'),
      btnStopCast: document.getElementById('btn-stop-cast'),
      btnPushDashboard: document.getElementById('btn-push-dashboard'),
      btnDownloadJson: document.getElementById('btn-download-json'),
      btnResetRun: document.getElementById('btn-reset-run'),
      valClickConnect: document.getElementById('val-click-connect'),
      valReceiverBoot: document.getElementById('val-receiver-boot'),
      valLoadPlay: document.getElementById('val-load-play'),
      valInitBuffer: document.getElementById('val-init-buffer'),
      valTotalBuffer: document.getElementById('val-total-buffer'),
      valRebufferSub: document.getElementById('val-rebuffer-sub'),
      valClickPlay: document.getElementById('val-click-play'),
      stageBadge: document.getElementById('stage-badge'),
      runMetaCaption: document.getElementById('run-meta-caption'),
      eventCountCaption: document.getElementById('event-count-caption'),
      logTbody: document.getElementById('sender-log-tbody'),
    };

    if (typeof window !== 'undefined' && window.isSecureContext === false && ui.secureWarn) {
      ui.secureWarn.classList.remove('hidden');
    }

    var params = new URLSearchParams(window.location.search || '');
    var queryAppId = params.get('appId');
    var queryCollector = params.get('collectorUrl');

    try {
      var savedAppId = queryAppId || localStorage.getItem(STORAGE_KEY_APP_ID) || '';
      var savedMedia = localStorage.getItem(STORAGE_KEY_MEDIA_URL);
      var savedCollector = queryCollector || localStorage.getItem(STORAGE_KEY_COLLECTOR_URL) || '';

      if (savedAppId && ui.inputAppId) ui.inputAppId.value = savedAppId;
      if (savedMedia && ui.inputMediaUrl) ui.inputMediaUrl.value = savedMedia;

      // Default to same-origin /api/logs only when served from our collector server (not GitHub Pages).
      if (ui.inputCollectorUrl) {
        if (savedCollector) {
          ui.inputCollectorUrl.value = savedCollector;
        } else if (
          window.location.hostname === '127.0.0.1' ||
          window.location.hostname === 'localhost' ||
          window.location.port === '3080' ||
          window.location.port === '3000'
        ) {
          ui.inputCollectorUrl.value = window.location.origin + '/api/logs';
        }
      }
    } catch (_err) {
      // Ignore storage access restrictions.
    }

    if (castApiAvailable) {
      setPill(ui.sdkPill, ui.sdkText, 'ok', 'Cast SDK Ready');
      if (ui.inputAppId && ui.inputAppId.value.trim()) {
        applyCastOptions(false);
      }
    }

    ui.btnApplyAppId.addEventListener('click', function () {
      applyCastOptions(true);
    });

    ui.inputCollectorUrl.addEventListener('change', function () {
      try {
        localStorage.setItem(STORAGE_KEY_COLLECTOR_URL, ui.inputCollectorUrl.value.trim());
      } catch (_err) {
        // Ignore storage errors.
      }
    });

    ui.btnConnectCast.addEventListener('click', function () {
      if (!applyCastOptions(false)) {
        applyCastOptions(true);
        return;
      }
      tracker.markPickerClicked(getMonotonicMs());
      cast.framework.CastContext.getInstance()
        .requestSession()
        .catch(function (err) {
          if (err !== 'cancel') {
            showToast('Cast connect error: ' + String(err), 'error');
          }
        });
    });

    ui.btnLoadMedia.addEventListener('click', function () {
      loadConfiguredMedia();
    });

    ui.btnPlayPause.addEventListener('click', function () {
      if (remotePlayerController && remotePlayer && remotePlayer.isConnected) {
        remotePlayerController.playOrPause();
      } else {
        showToast('No active Cast media session to play/pause.', 'warn');
      }
    });

    ui.btnStopCast.addEventListener('click', function () {
      if (!castApiAvailable || typeof cast === 'undefined' || !cast.framework) return;
      var castSession = cast.framework.CastContext.getInstance().getCurrentSession();
      if (castSession) {
        castSession.endSession(true);
      }
    });

    ui.btnPushDashboard.addEventListener('click', function () {
      pushEntriesToCollector(tracker.entries, true);
    });

    ui.btnDownloadJson.addEventListener('click', function () {
      downloadBenchmarkJson();
    });

    ui.btnResetRun.addEventListener('click', function () {
      tracker.reset();
      renderMetrics();
      showToast('Reset benchmark run timers and event buffer.', 'info');
    });

    renderMetrics();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', bootstrapUi);
    } else {
      bootstrapUi();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
