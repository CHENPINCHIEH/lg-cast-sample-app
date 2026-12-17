/**
 * LG TV Custom Cast Web Receiver (CAF v3 + CastDebugLogger + HTTPS Telemetry)
 *
 * Runs on LG webOS TVs (Cast Core) with the Google Cast Command and Control
 * (CaC) Tool as sender. Captures structured playback telemetry (MyLgLogEntry &
 * MyReceiverTelemetry), mirrors logs to CastDebugLogger (tag: MY_LG_LOG) and
 * console.*, and batches telemetry over HTTPS POST with strict mixed-content
 * protection and silent network-failure degradation.
 */
(function (root) {
  'use strict';

  var MY_LG_LOG_TAG = 'MY_LG_LOG';
  var MY_LG_CUSTOM_NAMESPACE = 'urn:x-cast:com.example.my_lg_logger';

  // Configurable default collector URL. Leave empty by default (no hardcoded
  // internal endpoints). Override via ?collectorUrl=https://your-collector.example
  // or via custom namespace command { "command": "SET_COLLECTOR_URL", "collectorUrl": "https://..." }.
  var DEFAULT_COLLECTOR_URL = '';

  var FLUSH_INTERVAL_MS = 2000;
  var FLUSH_BATCH_SIZE = 10;
  var MAX_PENDING_QUEUE_SIZE = 200;

  /**
   * Returns a monotonic timestamp in milliseconds using performance.now()
   * (zeroed at receiver page navigation start) to avoid wall-clock skew.
   * Falls back to Date.now() when performance.now is unavailable.
   * @return {number}
   */
  function getMyMonotonicMs() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  /**
   * Generates a unique session or event identifier without external dependencies.
   * @param {string} prefix
   * @return {string}
   */
  function generateMyId(prefix) {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return prefix + '-' + crypto.randomUUID();
    }
    var randomHex = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
    return prefix + '-' + Date.now().toString(36) + '-' + randomHex;
  }

  /**
   * Resolves collectorUrl from the receiver URL query string (?collectorUrl=...)
   * or falls back to the configured default.
   * @param {string} searchString
   * @param {string=} fallbackUrl
   * @return {string}
   */
  function resolveMyCollectorUrl(searchString, fallbackUrl) {
    var defaultUrl = typeof fallbackUrl === 'string' ? fallbackUrl.trim() : DEFAULT_COLLECTOR_URL;
    if (typeof searchString !== 'string' || searchString.length === 0) {
      return defaultUrl;
    }
    try {
      var params = new URLSearchParams(searchString);
      var fromQuery = params.get('collectorUrl');
      if (fromQuery && fromQuery.trim().length > 0) {
        return fromQuery.trim();
      }
    } catch (_err) {
      // Malformed query string falls back safely.
    }
    return defaultUrl;
  }

  /**
   * Mixed-content & URL protocol guard for telemetry shipping.
   *
   * If the receiver is loaded over https: and collectorUrl uses http:, blocks
   * network POSTs so the caller can log a single CastDebugLogger warning
   * instead of triggering noisy browser mixed-content errors.
   *
   * @param {string} pageProtocol e.g. 'https:' or 'http:'
   * @param {string} collectorUrl
   * @return {{
   *   allowed: boolean,
   *   blocked: boolean,
   *   isMixedContent: boolean,
   *   endpointUrl: string | null,
   *   reason: string
   * }}
   */
  function checkMyMixedContentRisk(pageProtocol, collectorUrl) {
    var trimmed = typeof collectorUrl === 'string' ? collectorUrl.trim() : '';
    if (!trimmed) {
      return {
        allowed: false,
        blocked: false,
        isMixedContent: false,
        endpointUrl: null,
        reason: 'Collector URL is not configured; telemetry will stay local in CastDebugLogger.',
      };
    }

    var parsed;
    try {
      parsed = new URL(trimmed);
    } catch (_err) {
      return {
        allowed: false,
        blocked: true,
        isMixedContent: false,
        endpointUrl: null,
        reason: 'Invalid collectorUrl format; skipping telemetry POSTs.',
      };
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return {
        allowed: false,
        blocked: true,
        isMixedContent: false,
        endpointUrl: null,
        reason: 'Unsupported collectorUrl protocol (' + parsed.protocol + '); only https: or http: is allowed.',
      };
    }

    var normalizedPageProtocol = typeof pageProtocol === 'string' ? pageProtocol.toLowerCase() : '';
    if (normalizedPageProtocol === 'https:' && parsed.protocol === 'http:') {
      return {
        allowed: false,
        blocked: true,
        isMixedContent: true,
        endpointUrl: null,
        reason:
          'Mixed-content risk detected: receiver is served over https: but collectorUrl uses http: (' +
          parsed.origin +
          '). Skipping network POSTs; use an HTTPS collector endpoint or CaC Tool Download Log fallback.',
      };
    }

    var normalizedPath = parsed.pathname.replace(/\/+$/, '');
    var endpointPath = normalizedPath.endsWith('/api/logs')
      ? normalizedPath
      : normalizedPath + '/api/logs';
    var endpointUrl = parsed.origin + endpointPath;

    return {
      allowed: true,
      blocked: false,
      isMixedContent: false,
      endpointUrl: endpointUrl,
      reason: 'OK',
    };
  }

  /**
   * Builds a normalized MyLgLogEntry object matching the collector backend schema.
   * @param {Object} fields
   * @return {Object}
   */
  function createMyLgLogEntry(fields) {
    var nowMs = typeof fields.timestampMs === 'number' ? fields.timestampMs : Date.now();
    var entry = {
      id: fields.id || generateMyId('evt'),
      timestamp: fields.timestamp || new Date(nowMs).toISOString(),
      timestampMs: nowMs,
      sessionId: fields.sessionId || 'unknown-session',
      level: fields.level || 'INFO',
      tag: fields.tag || MY_LG_LOG_TAG,
      eventType: fields.eventType || 'SYSTEM',
      message: String(fields.message || ''),
      source: 'receiver_live',
    };

    if (fields.userAgent !== undefined) entry.userAgent = fields.userAgent;
    if (fields.capabilities !== undefined) entry.capabilities = fields.capabilities;
    if (fields.detailedErrorCode !== undefined) entry.detailedErrorCode = fields.detailedErrorCode;
    if (fields.errorReason !== undefined) entry.errorReason = fields.errorReason;
    if (fields.receiverBootMs !== undefined) entry.receiverBootMs = fields.receiverBootMs;
    if (fields.startupLatencyMs !== undefined) entry.startupLatencyMs = fields.startupLatencyMs;
    if (fields.initialBufferMs !== undefined) entry.initialBufferMs = fields.initialBufferMs;
    if (fields.isBuffering !== undefined) entry.isBuffering = fields.isBuffering;
    if (fields.bufferingDurationMs !== undefined) entry.bufferingDurationMs = fields.bufferingDurationMs;
    if (fields.bufferingCount !== undefined) entry.bufferingCount = fields.bufferingCount;
    if (fields.rebufferCount !== undefined) entry.rebufferCount = fields.rebufferCount;
    if (fields.totalBufferingDurationMs !== undefined) {
      entry.totalBufferingDurationMs = fields.totalBufferingDurationMs;
    }
    if (fields.contentId !== undefined) entry.contentId = fields.contentId;
    if (fields.contentUrl !== undefined) entry.contentUrl = fields.contentUrl;
    if (fields.entity !== undefined) entry.entity = fields.entity;
    if (fields.data !== undefined) entry.data = fields.data;

    return entry;
  }

  /**
   * Tracks structured playback telemetry for the active LG TV receiver session
   * using monotonic clock deltas (performance.now()) to avoid clock skew.
   */
  function MyReceiverTelemetry(sessionId) {
    this.sessionId = sessionId || generateMyId('lg-tv');
    this.userAgent = '';
    this.capabilities = {
      isHdrSupported: undefined,
      isDvSupported: undefined,
    };
    this.contentId = undefined;
    this.contentUrl = undefined;
    this.entity = undefined;
    this.receiverBootMs = null;
    this.loadStartTimeMs = null;
    this.firstPlayingRecorded = false;
    this.firstPlayingMonoMs = null;
    this.hasPlaybackAdvanced = false;
    this.startupLatencyMs = null;
    this.initialBufferMs = null;
    this.bufferingCount = 0;
    this.rebufferCount = 0;
    this.totalBufferingDurationMs = 0;
    this.activeBufferingStartMs = null;
    this.activeBufferingIsInitial = false;
    this.errorCount = 0;
  }

  MyReceiverTelemetry.prototype.recordReady = function (monotonicNowMs) {
    var ts = typeof monotonicNowMs === 'number' ? monotonicNowMs : getMyMonotonicMs();
    this.receiverBootMs = Math.round(Math.max(0, ts));
    return this.receiverBootMs;
  };

  MyReceiverTelemetry.prototype.markMediaProgress = function (currentTimeSec) {
    if (typeof currentTimeSec === 'number' && Number.isFinite(currentTimeSec) && currentTimeSec >= 1.0) {
      this.hasPlaybackAdvanced = true;
    }
  };

  MyReceiverTelemetry.prototype.recordLoadStart = function (mediaInfo, monotonicNowMs) {
    var ts = typeof monotonicNowMs === 'number' ? monotonicNowMs : getMyMonotonicMs();
    this.contentId = mediaInfo && typeof mediaInfo.contentId === 'string' ? mediaInfo.contentId : undefined;
    this.contentUrl = mediaInfo && typeof mediaInfo.contentUrl === 'string' ? mediaInfo.contentUrl : undefined;
    this.entity = mediaInfo && typeof mediaInfo.entity === 'string' ? mediaInfo.entity : undefined;
    this.loadStartTimeMs = ts;
    this.firstPlayingRecorded = false;
    this.firstPlayingMonoMs = null;
    this.hasPlaybackAdvanced = false;
    this.startupLatencyMs = null;
    this.initialBufferMs = null;
    this.bufferingCount = 0;
    this.rebufferCount = 0;
    this.totalBufferingDurationMs = 0;
    this.activeBufferingStartMs = null;
    this.activeBufferingIsInitial = false;
  };

  MyReceiverTelemetry.prototype.recordBuffering = function (
    isBuffering,
    monotonicNowMs,
    currentTimeSec
  ) {
    var ts = typeof monotonicNowMs === 'number' ? monotonicNowMs : getMyMonotonicMs();
    this.markMediaProgress(currentTimeSec);
    if (isBuffering) {
      if (this.activeBufferingStartMs === null) {
        var isNearStart =
          typeof currentTimeSec !== 'number' ||
          !Number.isFinite(currentTimeSec) ||
          currentTimeSec < 1.0;
        var withinStartupWindow =
          this.firstPlayingMonoMs !== null && ts - this.firstPlayingMonoMs <= 2000;
        var isStartupBuffer =
          this.firstPlayingRecorded &&
          this.initialBufferMs === null &&
          !this.hasPlaybackAdvanced &&
          isNearStart &&
          withinStartupWindow;
        var isInitialEpisode = !this.firstPlayingRecorded || isStartupBuffer;
        this.bufferingCount += 1;
        if (!isInitialEpisode) {
          this.rebufferCount += 1;
        }
        this.activeBufferingStartMs = ts;
        this.activeBufferingIsInitial = isInitialEpisode;
      }
      return {
        started: true,
        isRebuffer: !this.activeBufferingIsInitial,
        bufferingDurationMs: undefined,
        initialBufferMs: this.initialBufferMs !== null ? this.initialBufferMs : undefined,
      };
    }
    var wasInitial = this.activeBufferingIsInitial;
    var closedMs = this.closeActiveBuffering(ts);
    if (wasInitial && closedMs !== undefined && this.initialBufferMs === null) {
      this.initialBufferMs = closedMs;
    }
    return {
      started: false,
      isRebuffer: !wasInitial,
      bufferingDurationMs: closedMs,
      initialBufferMs: this.initialBufferMs !== null ? this.initialBufferMs : undefined,
    };
  };

  MyReceiverTelemetry.prototype.closeActiveBuffering = function (monotonicNowMs) {
    if (this.activeBufferingStartMs === null) {
      return undefined;
    }
    var ts = typeof monotonicNowMs === 'number' ? monotonicNowMs : getMyMonotonicMs();
    var durationMs = Math.round(Math.max(0, ts - this.activeBufferingStartMs));
    this.totalBufferingDurationMs += durationMs;
    this.activeBufferingStartMs = null;
    this.activeBufferingIsInitial = false;
    return durationMs;
  };

  MyReceiverTelemetry.prototype.recordPlaying = function (monotonicNowMs) {
    var ts = typeof monotonicNowMs === 'number' ? monotonicNowMs : getMyMonotonicMs();
    var wasInitial = this.activeBufferingIsInitial;
    var closedBufferingMs = this.closeActiveBuffering(ts);
    if (wasInitial && closedBufferingMs !== undefined && this.initialBufferMs === null) {
      this.initialBufferMs = closedBufferingMs;
    }
    var measuredStartupLatencyMs;
    if (!this.firstPlayingRecorded) {
      if (this.loadStartTimeMs !== null) {
        measuredStartupLatencyMs = Math.round(Math.max(0, ts - this.loadStartTimeMs));
        this.startupLatencyMs = measuredStartupLatencyMs;
      }
      this.firstPlayingRecorded = true;
      this.firstPlayingMonoMs = ts;
    }
    return {
      startupLatencyMs: measuredStartupLatencyMs,
      initialBufferMs: this.initialBufferMs !== null ? this.initialBufferMs : undefined,
      closedBufferingMs: closedBufferingMs,
    };
  };

  MyReceiverTelemetry.prototype.getSnapshot = function () {
    return {
      sessionId: this.sessionId,
      contentId: this.contentId,
      contentUrl: this.contentUrl,
      entity: this.entity,
      receiverBootMs: this.receiverBootMs,
      loadStartTimeMs: this.loadStartTimeMs,
      startupLatencyMs: this.startupLatencyMs,
      initialBufferMs: this.initialBufferMs,
      bufferingCount: this.bufferingCount,
      rebufferCount: this.rebufferCount,
      totalBufferingDurationMs: this.totalBufferingDurationMs,
      errorCount: this.errorCount,
      capabilities: {
        isHdrSupported: this.capabilities.isHdrSupported,
        isDvSupported: this.capabilities.isDvSupported,
      },
    };
  };

  /**
   * Batched HTTPS telemetry shipper with mixed-content protection and silent
   * failure degradation so playback and CastDebugLogger are never disrupted.
   */
  function MyLgTelemetryTransport(options) {
    this.pageProtocol = options.pageProtocol || 'https:';
    this.fetchFn = options.fetchFn || (typeof fetch === 'function' ? fetch.bind(root) : null);
    this.onWarning = typeof options.onWarning === 'function' ? options.onWarning : function () {};
    this.queue = [];
    this.flushTimer = null;
    this.endpointUrl = null;
    this.networkAllowed = false;
    this.setCollectorUrl(options.collectorUrl || '');
  }

  MyLgTelemetryTransport.prototype.setCollectorUrl = function (nextUrl) {
    var guard = checkMyMixedContentRisk(this.pageProtocol, nextUrl);
    this.networkAllowed = guard.allowed;
    this.endpointUrl = guard.endpointUrl;
    if (guard.blocked) {
      this.onWarning(guard.reason, guard.isMixedContent);
    }
    return guard;
  };

  MyLgTelemetryTransport.prototype.enqueue = function (entry) {
    if (!this.networkAllowed || !this.endpointUrl || !this.fetchFn) {
      return;
    }
    if (this.queue.length >= MAX_PENDING_QUEUE_SIZE) {
      this.queue.shift();
    }
    this.queue.push(entry);

    if (this.queue.length >= FLUSH_BATCH_SIZE) {
      this.flush();
    } else if (this.flushTimer === null && typeof setTimeout === 'function') {
      var self = this;
      this.flushTimer = setTimeout(function () {
        self.flushTimer = null;
        self.flush();
      }, FLUSH_INTERVAL_MS);
    }
  };

  MyLgTelemetryTransport.prototype.flush = function () {
    if (this.flushTimer !== null && typeof clearTimeout === 'function') {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.networkAllowed || !this.endpointUrl || !this.fetchFn || this.queue.length === 0) {
      return;
    }

    var batch = this.queue.splice(0, FLUSH_BATCH_SIZE);
    var payload;
    try {
      payload = JSON.stringify({ entries: batch });
    } catch (_err) {
      return;
    }

    try {
      var req = this.fetchFn(this.endpointUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        mode: 'cors',
        keepalive: true,
      });
      if (req && typeof req.catch === 'function') {
        req.catch(function () {
          // Degrade silently on network/CORS failures so playback continues smoothly.
        });
      }
    } catch (_err) {
      // Degrade silently on synchronous fetch errors.
    }

    if (this.queue.length >= FLUSH_BATCH_SIZE) {
      this.flush();
    }
  };

  /**
   * Initializes the CAF v3 Web Receiver, CastDebugLogger, player event hooks,
   * custom namespace handler, and batched telemetry shipping.
   */
  function initMyLgWebReceiver() {
    if (typeof cast === 'undefined' || !cast.framework || !cast.framework.CastReceiverContext) {
      return null;
    }

    var context = cast.framework.CastReceiverContext.getInstance();
    var playerManager = context.getPlayerManager();
    var castDebugLogger =
      cast.debug && cast.debug.CastDebugLogger ? cast.debug.CastDebugLogger.getInstance() : null;

    var sessionId = generateMyId('lg-tv');
    var telemetry = new MyReceiverTelemetry(sessionId);

    /**
     * Mirrors a structured log entry to CastDebugLogger and console.* without
     * exposing secrets or interrupting playback.
     */
    function mirrorToDebugAndConsole(entry) {
      var serialized;
      try {
        serialized = JSON.stringify(entry);
      } catch (_err) {
        serialized = entry.message;
      }

      if (castDebugLogger) {
        try {
          if (entry.level === 'ERROR') {
            castDebugLogger.error(MY_LG_LOG_TAG, serialized);
          } else if (entry.level === 'WARN') {
            castDebugLogger.warn(MY_LG_LOG_TAG, serialized);
          } else if (entry.level === 'DEBUG') {
            castDebugLogger.debug(MY_LG_LOG_TAG, serialized);
          } else {
            castDebugLogger.info(MY_LG_LOG_TAG, serialized);
          }
        } catch (_err) {
          // Never interrupt playback if CastDebugLogger fails.
        }
      }

      if (typeof console !== 'undefined') {
        var prefix = '[' + MY_LG_LOG_TAG + '][' + entry.eventType + ']';
        if (entry.level === 'ERROR' && typeof console.error === 'function') {
          console.error(prefix, serialized);
        } else if (entry.level === 'WARN' && typeof console.warn === 'function') {
          console.warn(prefix, serialized);
        } else if (entry.level === 'DEBUG' && typeof console.debug === 'function') {
          console.debug(prefix, serialized);
        } else if (typeof console.info === 'function') {
          console.info(prefix, serialized);
        }
      }
    }

    var initialCollectorUrl = resolveMyCollectorUrl(
      typeof window !== 'undefined' && window.location ? window.location.search : '',
      DEFAULT_COLLECTOR_URL
    );

    var transport = new MyLgTelemetryTransport({
      pageProtocol:
        typeof window !== 'undefined' && window.location ? window.location.protocol : 'https:',
      collectorUrl: initialCollectorUrl,
      onWarning: function (reason, isMixedContent) {
        var warnEntry = createMyLgLogEntry({
          sessionId: telemetry.sessionId,
          level: 'WARN',
          eventType: isMixedContent ? 'MIXED_CONTENT_WARNING' : 'SYSTEM',
          message: reason,
          data: {
            pageProtocol:
              typeof window !== 'undefined' && window.location ? window.location.protocol : '',
            isMixedContent: isMixedContent,
          },
        });
        mirrorToDebugAndConsole(warnEntry);
      },
    });

    function broadcastMetricsToSender(stage, extraFields) {
      if (typeof context.sendCustomMessage !== 'function') {
        return;
      }
      try {
        var payload = {
          type: 'METRICS_UPDATE',
          stage: stage,
          sessionId: telemetry.sessionId,
          userAgent: telemetry.userAgent,
          capabilities: {
            isHdrSupported: telemetry.capabilities.isHdrSupported,
            isDvSupported: telemetry.capabilities.isDvSupported,
          },
          contentId: telemetry.contentId,
          receiverBootMs: telemetry.receiverBootMs,
          loadToPlayMs: telemetry.startupLatencyMs,
          initialBufferMs: telemetry.initialBufferMs,
          totalBufferMs: telemetry.totalBufferingDurationMs,
          rebufferCount: telemetry.rebufferCount,
          bufferingCount: telemetry.bufferingCount,
          errorCount: telemetry.errorCount,
        };
        if (extraFields && typeof extraFields === 'object') {
          if (extraFields.detailedErrorCode !== undefined) {
            payload.detailedErrorCode = extraFields.detailedErrorCode;
          }
          if (extraFields.errorReason !== undefined) {
            payload.errorReason = extraFields.errorReason;
          }
          if (extraFields.message !== undefined) {
            payload.message = extraFields.message;
          }
        }
        context.sendCustomMessage(MY_LG_CUSTOM_NAMESPACE, undefined, payload);
      } catch (_err) {
        // Safe no-op when no sender is connected or system is not ready yet.
      }
    }

    function emitTelemetry(fields, flushImmediately) {
      var entry = createMyLgLogEntry(
        Object.assign({ sessionId: telemetry.sessionId }, fields)
      );
      mirrorToDebugAndConsole(entry);
      transport.enqueue(entry);
      if (flushImmediately) {
        transport.flush();
      }
      if (
        entry.eventType === 'READY' ||
        entry.eventType === 'LOAD' ||
        entry.eventType === 'BUFFERING' ||
        entry.eventType === 'PLAYING' ||
        entry.eventType === 'MEDIA_FINISHED' ||
        entry.eventType === 'ERROR' ||
        entry.eventType === 'LOAD_ERROR'
      ) {
        broadcastMetricsToSender(entry.eventType, entry);
      }
      return entry;
    }

    if (castDebugLogger) {
      castDebugLogger.loggerLevelByEvents = {
        'cast.framework.events.category.CORE': cast.framework.LoggerLevel.INFO,
        'cast.framework.events.EventType.MEDIA_STATUS': cast.framework.LoggerLevel.DEBUG,
      };
      castDebugLogger.loggerLevelByTags = {};
      castDebugLogger.loggerLevelByTags[MY_LG_LOG_TAG] = cast.framework.LoggerLevel.DEBUG;
    }

    // 1. READY lifecycle event
    context.addEventListener(cast.framework.system.EventType.READY, function (readyEvent) {
      if (castDebugLogger && !castDebugLogger.debugOverlayElement_) {
        castDebugLogger.setEnabled(true);
        castDebugLogger.showDebugLogs(true);
      }

      var caps = {};
      try {
        caps = context.getDeviceCapabilities() || {};
      } catch (_err) {
        caps = {};
      }

      var dcEnum = cast.framework.system.DeviceCapabilities || {};
      var hdrKey = dcEnum.IS_HDR_SUPPORTED || 'is_hdr_supported';
      var dvKey = dcEnum.IS_DV_SUPPORTED || 'is_dv_supported';

      var isHdrSupported = Boolean(caps[hdrKey]);
      var isDvSupported = Boolean(caps[dvKey]);
      var ua = typeof navigator !== 'undefined' && navigator.userAgent ? navigator.userAgent : '';

      var bootMs = telemetry.recordReady(getMyMonotonicMs());
      telemetry.userAgent = ua;
      telemetry.capabilities = {
        isHdrSupported: isHdrSupported,
        isDvSupported: isDvSupported,
      };

      emitTelemetry(
        {
          level: 'INFO',
          eventType: 'READY',
          message:
            'LG Web Receiver READY in ' +
            bootMs +
            ' ms (HDR=' +
            isHdrSupported +
            ', DV=' +
            isDvSupported +
            ')',
          receiverBootMs: bootMs,
          userAgent: ua,
          capabilities: {
            isHdrSupported: isHdrSupported,
            isDvSupported: isDvSupported,
          },
          data: {
            receiverBootMs: bootMs,
            readyData: readyEvent && readyEvent.data ? readyEvent.data : {},
            rawCapabilities: {
              IS_HDR_SUPPORTED: isHdrSupported,
              IS_DV_SUPPORTED: isDvSupported,
            },
          },
        },
        true
      );
    });

    // 2. LOAD message interceptor
    playerManager.setMessageInterceptor(
      cast.framework.messages.MessageType.LOAD,
      function (loadRequestData) {
        if (!loadRequestData || !loadRequestData.media) {
          var loadErr = new cast.framework.messages.ErrorData(
            cast.framework.messages.ErrorType.LOAD_FAILED
          );
          var reasonEnum = cast.framework.messages.ErrorReason || {};
          // CAF typings define INVALID_PARAMS; keep INVALID_PARAM fallback for compatibility.
          loadErr.reason =
            reasonEnum.INVALID_PARAMS || reasonEnum.INVALID_PARAM || 'INVALID_PARAMS';

          telemetry.errorCount += 1;
          emitTelemetry(
            {
              level: 'ERROR',
              eventType: 'LOAD_ERROR',
              message: 'LOAD request rejected: missing media object',
              errorReason: String(loadErr.reason),
              detailedErrorCode:
                cast.framework.events &&
                cast.framework.events.DetailedErrorCode &&
                cast.framework.events.DetailedErrorCode.LOAD_FAILED !== undefined
                  ? cast.framework.events.DetailedErrorCode.LOAD_FAILED
                  : 905,
              data: {
                errorType: cast.framework.messages.ErrorType.LOAD_FAILED,
                errorReason: loadErr.reason,
              },
            },
            true
          );
          return loadErr;
        }

        var monoNowMs = getMyMonotonicMs();
        telemetry.recordLoadStart(loadRequestData.media, monoNowMs);

        emitTelemetry({
          level: 'INFO',
          eventType: 'LOAD',
          message:
            'Intercepted LOAD request for ' +
            (telemetry.contentId || telemetry.entity || telemetry.contentUrl || 'unknown-media'),
          contentId: telemetry.contentId,
          contentUrl: telemetry.contentUrl,
          entity: telemetry.entity,
          data: {
            loadStartTimeMs: Math.round(monoNowMs),
            streamType: loadRequestData.media.streamType,
            contentType: loadRequestData.media.contentType,
          },
        });

        return loadRequestData;
      }
    );

    // 3. Core playback event listeners
    var EventType = cast.framework.events.EventType;

    playerManager.addEventListener(EventType.PLAYING, function () {
      var result = telemetry.recordPlaying(getMyMonotonicMs());
      emitTelemetry({
        level: 'INFO',
        eventType: 'PLAYING',
        message:
          result.startupLatencyMs !== undefined
            ? 'Playback started (load-to-play: ' + result.startupLatencyMs + ' ms)'
            : 'Playback resumed',
        startupLatencyMs: result.startupLatencyMs,
        initialBufferMs: result.initialBufferMs,
        bufferingDurationMs: result.closedBufferingMs,
        bufferingCount: telemetry.bufferingCount,
        rebufferCount: telemetry.rebufferCount,
        totalBufferingDurationMs: telemetry.totalBufferingDurationMs,
        contentId: telemetry.contentId,
      });
    });

    playerManager.addEventListener(EventType.BUFFERING, function (event) {
      var isBuffering = Boolean(event && event.isBuffering);
      var currentTimeSec;
      try {
        if (typeof playerManager.getCurrentTimeSec === 'function') {
          currentTimeSec = playerManager.getCurrentTimeSec();
        }
      } catch (_err) {
        currentTimeSec = undefined;
      }
      var result = telemetry.recordBuffering(isBuffering, getMyMonotonicMs(), currentTimeSec);
      emitTelemetry({
        level: isBuffering ? 'WARN' : 'INFO',
        eventType: 'BUFFERING',
        message: isBuffering
          ? (result.isRebuffer
              ? 'Rebuffering started (rebuffer #' + telemetry.rebufferCount + ')'
              : 'Initial buffering started')
          : 'Buffering ended (' + (result.bufferingDurationMs || 0) + ' ms)',
        isBuffering: isBuffering,
        initialBufferMs: result.initialBufferMs,
        bufferingDurationMs: result.bufferingDurationMs,
        bufferingCount: telemetry.bufferingCount,
        rebufferCount: telemetry.rebufferCount,
        totalBufferingDurationMs: telemetry.totalBufferingDurationMs,
        contentId: telemetry.contentId,
        data:
          typeof currentTimeSec === 'number' && Number.isFinite(currentTimeSec)
            ? { currentTime: currentTimeSec }
            : undefined,
      });
    });

    playerManager.addEventListener(EventType.PAUSE, function (event) {
      emitTelemetry({
        level: 'INFO',
        eventType: 'PAUSE',
        message: 'Playback paused',
        contentId: telemetry.contentId,
        data: {
          ended: Boolean(event && event.ended),
        },
      });
    });

    playerManager.addEventListener(EventType.MEDIA_FINISHED, function (event) {
      var closedBufferingMs = telemetry.closeActiveBuffering(getMyMonotonicMs());
      emitTelemetry(
        {
          level: 'INFO',
          eventType: 'MEDIA_FINISHED',
          message:
            'Media finished (reason=' +
            (event && event.endedReason ? String(event.endedReason) : 'UNKNOWN') +
            ')',
          initialBufferMs: telemetry.initialBufferMs !== null ? telemetry.initialBufferMs : undefined,
          bufferingDurationMs: closedBufferingMs,
          bufferingCount: telemetry.bufferingCount,
          rebufferCount: telemetry.rebufferCount,
          totalBufferingDurationMs: telemetry.totalBufferingDurationMs,
          contentId: telemetry.contentId,
          data: {
            endedReason: event && event.endedReason,
            currentMediaTime: event && event.currentMediaTime,
            telemetrySnapshot: telemetry.getSnapshot(),
          },
        },
        true
      );
    });

    playerManager.addEventListener(EventType.MEDIA_STATUS, function (event) {
      var mediaStatus = event && event.mediaStatus ? event.mediaStatus : null;
      if (mediaStatus && typeof mediaStatus.currentTime === 'number') {
        telemetry.markMediaProgress(mediaStatus.currentTime);
      }
      emitTelemetry({
        level: 'DEBUG',
        eventType: 'MEDIA_STATUS',
        message:
          'Media status update: ' +
          (mediaStatus && mediaStatus.playerState ? mediaStatus.playerState : 'UNKNOWN'),
        contentId: telemetry.contentId,
        data: mediaStatus
          ? {
              playerState: mediaStatus.playerState,
              currentTime: mediaStatus.currentTime,
              idleReason: mediaStatus.idleReason,
            }
          : {},
      });
    });

    // 4. Player ERROR event listener
    playerManager.addEventListener(EventType.ERROR, function (event) {
      telemetry.closeActiveBuffering(getMyMonotonicMs());
      telemetry.errorCount += 1;

      var detailedErrorCode =
        event && typeof event.detailedErrorCode === 'number' ? event.detailedErrorCode : 999;
      var errorMessage = 'Player error occurred';
      if (event && event.error) {
        if (typeof event.error === 'string') {
          errorMessage = event.error;
        } else if (typeof event.error.message === 'string') {
          errorMessage = event.error.message;
        }
      }

      emitTelemetry(
        {
          level: 'ERROR',
          eventType: 'ERROR',
          message: 'Playback ERROR (code=' + detailedErrorCode + '): ' + errorMessage,
          detailedErrorCode: detailedErrorCode,
          errorReason: event && event.reason ? String(event.reason) : undefined,
          bufferingCount: telemetry.bufferingCount,
          totalBufferingDurationMs: telemetry.totalBufferingDurationMs,
          contentId: telemetry.contentId,
          data: {
            detailedErrorCode: detailedErrorCode,
            reason: event && event.reason,
            severity: event && event.severity,
            errorMessage: errorMessage,
          },
        },
        true
      );
    });

    // 5. Custom namespace listener for CaC Tool commands
    context.addCustomMessageListener(MY_LG_CUSTOM_NAMESPACE, function (customEvent) {
      var payload = customEvent ? customEvent.data : null;
      if (typeof payload === 'string') {
        try {
          payload = JSON.parse(payload);
        } catch (_err) {
          payload = { command: payload };
        }
      }

      if (!payload || typeof payload !== 'object') {
        emitTelemetry({
          level: 'WARN',
          eventType: 'CUSTOM_COMMAND',
          message: 'Ignored malformed custom namespace message',
        });
        return;
      }

      var command = typeof payload.command === 'string' ? payload.command.toUpperCase() : '';
      if (command === 'SET_COLLECTOR_URL') {
        var nextUrl = typeof payload.collectorUrl === 'string' ? payload.collectorUrl : '';
        var guardResult = transport.setCollectorUrl(nextUrl);
        emitTelemetry(
          {
            level: guardResult.allowed ? 'INFO' : 'WARN',
            eventType: 'CUSTOM_COMMAND',
            message: guardResult.allowed
              ? 'Updated collectorUrl via custom namespace'
              : 'collectorUrl update rejected: ' + guardResult.reason,
            data: {
              command: command,
              allowed: guardResult.allowed,
              isMixedContent: guardResult.isMixedContent,
            },
          },
          guardResult.allowed
        );
      } else if (command === 'EMIT_TEST_ERROR') {
        var syntheticCode =
          typeof payload.detailedErrorCode === 'number' ? payload.detailedErrorCode : 301;
        var syntheticMsg =
          typeof payload.message === 'string'
            ? payload.message
            : 'Synthetic test error triggered via CaC Tool custom namespace';
        telemetry.errorCount += 1;
        emitTelemetry(
          {
            level: 'ERROR',
            eventType: 'ERROR',
            message: syntheticMsg,
            detailedErrorCode: syntheticCode,
            errorReason: 'APP_ERROR',
            data: {
              synthetic: true,
              command: command,
              detailedErrorCode: syntheticCode,
            },
          },
          true
        );
      } else if (command === 'FLUSH_LOGS') {
        emitTelemetry(
          {
            level: 'INFO',
            eventType: 'CUSTOM_COMMAND',
            message: 'Manual telemetry flush requested via CaC Tool',
            data: { command: command },
          },
          true
        );
      } else if (command === 'GET_TELEMETRY') {
        emitTelemetry(
          {
            level: 'INFO',
            eventType: 'CUSTOM_COMMAND',
            message: 'Current MyReceiverTelemetry snapshot',
            receiverBootMs:
              telemetry.receiverBootMs !== null ? telemetry.receiverBootMs : undefined,
            data: {
              command: command,
              telemetry: telemetry.getSnapshot(),
            },
          },
          true
        );
        broadcastMetricsToSender('TELEMETRY_SYNC');
      } else {
        emitTelemetry({
          level: 'WARN',
          eventType: 'CUSTOM_COMMAND',
          message: 'Unknown custom namespace command: ' + command,
          data: { command: command },
        });
      }
    });

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', function () {
        transport.flush();
      });
    }

    var receiverOptions = new cast.framework.CastReceiverOptions();
    receiverOptions.customNamespaces = {};
    receiverOptions.customNamespaces[MY_LG_CUSTOM_NAMESPACE] =
      cast.framework.system.MessageType.JSON;

    // DEVELOPMENT-ONLY: Extended inactivity timeout keeps the receiver open while
    // iterating with the CaC Tool. Remove or lower this before production rollout.
    receiverOptions.maxInactivity = 3600;

    context.start(receiverOptions);

    return {
      context: context,
      playerManager: playerManager,
      telemetry: telemetry,
      transport: transport,
    };
  }

  var exported = {
    MY_LG_LOG_TAG: MY_LG_LOG_TAG,
    MY_LG_CUSTOM_NAMESPACE: MY_LG_CUSTOM_NAMESPACE,
    DEFAULT_COLLECTOR_URL: DEFAULT_COLLECTOR_URL,
    resolveMyCollectorUrl: resolveMyCollectorUrl,
    checkMyMixedContentRisk: checkMyMixedContentRisk,
    createMyLgLogEntry: createMyLgLogEntry,
    MyReceiverTelemetry: MyReceiverTelemetry,
    MyLgTelemetryTransport: MyLgTelemetryTransport,
    initMyLgWebReceiver: initMyLgWebReceiver,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  } else {
    root.MyLgReceiver = exported;
    if (typeof window !== 'undefined' && typeof cast !== 'undefined') {
      initMyLgWebReceiver();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
