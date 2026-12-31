import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher_string.dart';
import '../common.dart';
import '../models/platform_model.dart';
import 'multi_window_manager.dart';

enum PqtUpdateStatus {
  idle,
  checking,
  upToDate,
  available,
  error,
}

class PqtUpdateInfo {
  final String version;
  final String releaseNotes;
  final String? downloadUrl;
  final String? assetName;
  final String? expectedSha256;
  final String? htmlUrl;
  final bool mandatory;
  final int? fileSize;

  const PqtUpdateInfo({
    required this.version,
    required this.releaseNotes,
    this.downloadUrl,
    this.assetName,
    this.expectedSha256,
    this.htmlUrl,
    this.mandatory = false,
    this.fileSize,
  });
}

/// Pure-Dart streaming SHA-256 (FIPS 180-4) to verify downloaded installers
/// without adding extra pubspec dependencies.
class PqtSha256Sink {
  static const List<int> _k = <int>[
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
    0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
    0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
    0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
    0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];

  final Uint32List _h = Uint32List.fromList(const <int>[
    0x6a09e667,
    0xbb67ae85,
    0x3c6ef372,
    0xa54ff53a,
    0x510e527f,
    0x9b05688c,
    0x1f83d9ab,
    0x5be0cd19,
  ]);
  final Uint8List _buffer = Uint8List(64);
  final Uint32List _w = Uint32List(64);
  int _bufferLen = 0;
  int _totalBytes = 0;
  bool _closed = false;

  void add(List<int> data) {
    if (_closed) {
      throw StateError('SHA-256 sink is already closed');
    }
    int offset = 0;
    final int len = data.length;
    _totalBytes += len;

    if (_bufferLen > 0) {
      final int take = 64 - _bufferLen;
      if (len < take) {
        _buffer.setRange(_bufferLen, _bufferLen + len, data);
        _bufferLen += len;
        return;
      }
      _buffer.setRange(_bufferLen, 64, data, 0);
      _processBlock(_buffer, 0);
      offset = take;
      _bufferLen = 0;
    }

    while (offset + 64 <= len) {
      _processBlock(data, offset);
      offset += 64;
    }

    if (offset < len) {
      _bufferLen = len - offset;
      _buffer.setRange(0, _bufferLen, data, offset);
    }
  }

  String digestHex() {
    if (!_closed) {
      _closed = true;
      final int bitLen = _totalBytes * 8;
      _buffer[_bufferLen++] = 0x80;
      if (_bufferLen > 56) {
        _buffer.fillRange(_bufferLen, 64, 0);
        _processBlock(_buffer, 0);
        _bufferLen = 0;
      }
      _buffer.fillRange(_bufferLen, 56, 0);
      final int hi = (bitLen ~/ 0x100000000) & 0xffffffff;
      final int lo = bitLen & 0xffffffff;
      _buffer[56] = (hi >> 24) & 0xff;
      _buffer[57] = (hi >> 16) & 0xff;
      _buffer[58] = (hi >> 8) & 0xff;
      _buffer[59] = hi & 0xff;
      _buffer[60] = (lo >> 24) & 0xff;
      _buffer[61] = (lo >> 16) & 0xff;
      _buffer[62] = (lo >> 8) & 0xff;
      _buffer[63] = lo & 0xff;
      _processBlock(_buffer, 0);
    }

    final sb = StringBuffer();
    for (int i = 0; i < 8; i++) {
      sb.write(_h[i].toRadixString(16).padLeft(8, '0'));
    }
    return sb.toString();
  }

  void _processBlock(List<int> block, int offset) {
    for (int i = 0; i < 16; i++) {
      final int j = offset + i * 4;
      _w[i] = ((block[j] & 0xff) << 24) |
          ((block[j + 1] & 0xff) << 16) |
          ((block[j + 2] & 0xff) << 8) |
          (block[j + 3] & 0xff);
    }
    for (int i = 16; i < 64; i++) {
      final int w15 = _w[i - 15];
      final int s0 = _rotr(w15, 7) ^ _rotr(w15, 18) ^ (w15 >>> 3);
      final int w2 = _w[i - 2];
      final int s1 = _rotr(w2, 17) ^ _rotr(w2, 19) ^ (w2 >>> 10);
      _w[i] = (_w[i - 16] + s0 + _w[i - 7] + s1) & 0xffffffff;
    }

    int a = _h[0];
    int b = _h[1];
    int c = _h[2];
    int d = _h[3];
    int e = _h[4];
    int f = _h[5];
    int g = _h[6];
    int h = _h[7];

    for (int i = 0; i < 64; i++) {
      final int s1 = _rotr(e, 6) ^ _rotr(e, 11) ^ _rotr(e, 25);
      final int ch = (e & f) ^ ((~e & 0xffffffff) & g);
      final int temp1 = (h + s1 + ch + _k[i] + _w[i]) & 0xffffffff;
      final int s0 = _rotr(a, 2) ^ _rotr(a, 13) ^ _rotr(a, 22);
      final int maj = (a & b) ^ (a & c) ^ (b & c);
      final int temp2 = (s0 + maj) & 0xffffffff;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) & 0xffffffff;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) & 0xffffffff;
    }

    _h[0] = (_h[0] + a) & 0xffffffff;
    _h[1] = (_h[1] + b) & 0xffffffff;
    _h[2] = (_h[2] + c) & 0xffffffff;
    _h[3] = (_h[3] + d) & 0xffffffff;
    _h[4] = (_h[4] + e) & 0xffffffff;
    _h[5] = (_h[5] + f) & 0xffffffff;
    _h[6] = (_h[6] + g) & 0xffffffff;
    _h[7] = (_h[7] + h) & 0xffffffff;
  }

  static int _rotr(int x, int n) => ((x >>> n) | (x << (32 - n))) & 0xffffffff;

  static String hashBytes(List<int> bytes) {
    final sink = PqtSha256Sink();
    sink.add(bytes);
    return sink.digestHex();
  }
}

/// PQT Desk Auto-Updater
/// Kiem tra phien ban moi tu GitHub Releases (+ update-manifest.json / SHA256SUMS.txt),
/// ho tro cap nhat bat buoc, xac thuc SHA-256 va tu dong cai dat + khoi dong lai tren Windows.
class PqtUpdater {
  // Cac hang so nay duoc patch tu dong khi build tren GitHub Actions
  static const String appName = 'PQT Desk';
  static const String currentVersion = '1.0.8';
  static const String updateBaseUrl = 'https://update-remote.pctq.id.vn';
  static const String githubRepo = 'tienpctq/pqt-desk';
  static const String defaultRendezvousServer = 'remote.pctq.id.vn:25782';
  static const String defaultRelayServer = 'remote.pctq.id.vn:26536';
  static const String defaultApiServer = 'https://api-remote.pctq.id.vn';
  static const String defaultPublicKey =
      'KzLlQCtYht8S5b+8qiL6ZPxUSvB2YzgkRihckPoU67w=';
  static const String _legacyTypoPublicKey =
      'KzLlQCtYHt8S5b+8qiL6ZPxUSvB2YzgkRihckPoU67w=';

  static Future<void> ensureDefaultServerConfig() async {
    if (isWeb) return;
    const defaults = <String, String>{
      'custom-rendezvous-server': defaultRendezvousServer,
      'relay-server': defaultRelayServer,
      'api-server': defaultApiServer,
      'key': defaultPublicKey,
    };
    for (final entry in defaults.entries) {
      if (entry.value.isEmpty) continue;
      try {
        final current = (await bind.mainGetOption(key: entry.key)).trim();
        if (current.isEmpty ||
            (entry.key == 'key' && current == _legacyTypoPublicKey)) {
          await bind.mainSetOption(key: entry.key, value: entry.value);
        }
      } catch (_) {}
    }
  }

  static const Color brandTeal = Color(0xFF006B61);
  static const Color brandTealLight = Color(0xFF00897B);
  static const Color brandTealDark = Color(0xFF003E3A);
  static const Color brandGold = Color(0xFFF5B400);

  static const String _kOptAutoCheck = 'pqt-auto-check-update';
  static const String _kOptSkippedVersion = 'pqt-skipped-version';

  static final ValueNotifier<PqtUpdateStatus> status =
      ValueNotifier<PqtUpdateStatus>(PqtUpdateStatus.idle);
  static final ValueNotifier<PqtUpdateInfo?> availableUpdate =
      ValueNotifier<PqtUpdateInfo?>(null);
  static final ValueNotifier<String?> lastError = ValueNotifier<String?>(null);
  static final ValueNotifier<DateTime?> lastCheckedAt =
      ValueNotifier<DateTime?>(null);

  static bool _checkedThisSession = false;
  static bool _isChecking = false;
  static bool _dialogOpen = false;

  static bool isAutoCheckEnabled() {
    try {
      return bind.mainGetLocalOption(key: _kOptAutoCheck) != 'N';
    } catch (_) {
      return true;
    }
  }

  static Future<void> setAutoCheckEnabled(bool enabled) async {
    try {
      await bind.mainSetLocalOption(
        key: _kOptAutoCheck,
        value: enabled ? 'Y' : 'N',
      );
    } catch (e) {
      debugPrint('[PqtUpdater] Failed to save auto-check preference: $e');
    }
  }

  static String getSkippedVersion() {
    try {
      return bind.mainGetLocalOption(key: _kOptSkippedVersion).trim();
    } catch (_) {
      return '';
    }
  }

  static Future<void> setSkippedVersion(String version) async {
    try {
      await bind.mainSetLocalOption(
        key: _kOptSkippedVersion,
        value: version.trim(),
      );
    } catch (e) {
      debugPrint('[PqtUpdater] Failed to save skipped version: $e');
    }
  }

  /// Kiem tra phien ban moi.
  /// [silent] = true khi tu dong kiem tra luc mo app.
  static Future<void> checkForUpdate(
    BuildContext context, {
    bool silent = true,
  }) async {
    if (isWeb) return;
    if (silent && _checkedThisSession) return;
    if (_isChecking) return;

    final hasPrimary = updateBaseUrl.isNotEmpty && !updateBaseUrl.startsWith('__');
    final hasGithub = githubRepo.isNotEmpty && !githubRepo.startsWith('__');
    if (!hasPrimary && !hasGithub) {
      if (!silent && context.mounted) {
        _showInfoSnack(context, 'Chưa cấu hình nguồn kiểm tra cập nhật.');
      }
      return;
    }

    if (silent) {
      _checkedThisSession = true;
      if (!isAutoCheckEnabled()) return;
    }

    _isChecking = true;
    status.value = PqtUpdateStatus.checking;
    lastError.value = null;

    try {
      final info = await _fetchLatestUpdateInfo();
      lastCheckedAt.value = DateTime.now();

      if (info == null) {
        status.value = PqtUpdateStatus.error;
        lastError.value = 'Không thể kiểm tra phiên bản mới lúc này.';
        if (!silent && context.mounted) {
          _showInfoSnack(context, lastError.value!);
        }
        return;
      }

      if (isNewerVersion(info.version, currentVersion)) {
        availableUpdate.value = info;
        status.value = PqtUpdateStatus.available;

        final skipped = getSkippedVersion();
        final shouldSkipPopup =
            silent && !info.mandatory && skipped.isNotEmpty && skipped == info.version;

        if (!shouldSkipPopup && context.mounted) {
          await openAvailableUpdateDialog(context);
        }
      } else {
        availableUpdate.value = null;
        status.value = PqtUpdateStatus.upToDate;
        if (!silent && context.mounted) {
          _showInfoSnack(
            context,
            '$appName đang ở phiên bản mới nhất (v$currentVersion).',
          );
        }
      }
    } catch (e) {
      debugPrint('[PqtUpdater] Check update error: $e');
      status.value = PqtUpdateStatus.error;
      lastError.value = 'Lỗi kết nối khi kiểm tra cập nhật.';
      if (!silent && context.mounted) {
        _showInfoSnack(context, lastError.value!);
      }
    } finally {
      _isChecking = false;
    }
  }

  static Future<void> openAvailableUpdateDialog(BuildContext context) async {
    final info = availableUpdate.value;
    if (info == null || _dialogOpen || !context.mounted) return;
    _dialogOpen = true;
    try {
      await showDialog<void>(
        context: context,
        barrierDismissible: false,
        builder: (ctx) => _PqtUpdateDialog(info: info),
      );
    } finally {
      _dialogOpen = false;
    }
  }

  static Future<PqtUpdateInfo?> _fetchLatestUpdateInfo() async {
    final platform = currentPlatformKey();

    // 1. Nguon chinh: Cloudflare Worker proxy tren ten mien rieng (tranh chan GitHub & rate-limit IP NAT)
    final base = updateBaseUrl.trim().replaceAll(RegExp(r'/+$'), '');
    if (base.isNotEmpty && !base.startsWith('__')) {
      for (final manifestUrl in [
        '$base/update-manifest.json',
        '$base/update-manifest.json?nocache=1',
      ]) {
        final manifest = await _fetchJson(manifestUrl);
        if (manifest != null) {
          final info = buildUpdateInfoFromManifest(
            manifest: manifest,
            currentVersion: currentVersion,
            platform: platform,
            baseUrl: base,
          );
          if (info != null &&
              info.downloadUrl != null &&
              info.downloadUrl!.isNotEmpty) {
            return info;
          }
        }
      }
    }

    // 2. Nguon du phong (Fallback): GitHub Releases API truc tiep
    if (githubRepo.isEmpty || githubRepo.startsWith('__')) return null;
    final release = await _fetchJson(
      'https://api.github.com/repos/$githubRepo/releases/latest',
      accept: 'application/vnd.github+json',
    );
    if (release == null) return null;

    final assets = release['assets'] as List<dynamic>? ?? const [];

    Map<String, dynamic>? manifest;
    final manifestAsset = _findAssetByName(assets, 'update-manifest.json');
    final manifestUrl = manifestAsset?['browser_download_url'] as String?;
    if (manifestUrl != null && manifestUrl.isNotEmpty) {
      manifest = await _fetchJson(manifestUrl);
    }

    Map<String, String> sha256Map = const {};
    final sumsAsset = _findAssetByName(assets, 'sha256sums.txt');
    final sumsUrl = sumsAsset?['browser_download_url'] as String?;
    if (sumsUrl != null && sumsUrl.isNotEmpty) {
      final sumsText = await _fetchText(sumsUrl);
      if (sumsText != null) {
        sha256Map = parseSha256Sums(sumsText);
      }
    }

    return buildUpdateInfo(
      release: release,
      currentVersion: currentVersion,
      platform: platform,
      manifest: manifest,
      sha256Map: sha256Map,
    );
  }

  static PqtUpdateInfo? buildUpdateInfoFromManifest({
    required Map<String, dynamic> manifest,
    required String currentVersion,
    required String platform,
    String baseUrl = '',
  }) {
    final rawTag = (manifest['version'] as String?) ??
        (manifest['tag_name'] as String? ?? '');
    final latestVer = normalizeVersion(rawTag);
    if (latestVer.isEmpty) return null;

    final tagName = (manifest['tag_name'] as String? ?? '').trim().isNotEmpty
        ? (manifest['tag_name'] as String).trim()
        : 'v$latestVer';

    String? assetName;
    String? downloadUrl;
    String? expectedSha256;
    int? assetSize;

    final manifestAssets = manifest['assets'];
    if (manifestAssets is Map<String, dynamic>) {
      final platformEntry = manifestAssets[platform];
      if (platformEntry is Map<String, dynamic>) {
        final rawName = (platformEntry['name'] as String? ?? '').trim();
        if (rawName.isNotEmpty) assetName = rawName;

        final rawUrl = (platformEntry['download_url'] as String? ?? '').trim();
        if (rawUrl.isNotEmpty) {
          downloadUrl = rawUrl;
        } else if (baseUrl.isNotEmpty && assetName != null) {
          final cleanBase = baseUrl.replaceAll(RegExp(r'/+$'), '');
          downloadUrl =
              '$cleanBase/download/${Uri.encodeComponent(tagName)}/${Uri.encodeComponent(assetName)}';
        }

        final sha = (platformEntry['sha256'] as String? ?? '').trim().toLowerCase();
        if (_isValidSha256(sha)) {
          expectedSha256 = sha;
        }
        final rawSize = platformEntry['size'];
        if (rawSize is int) assetSize = rawSize;
      }
    }

    final releaseTitle = (manifest['release_title'] as String? ?? '').trim();
    final notes = (manifest['release_notes'] as String? ?? '').trim();
    final minVersion = normalizeVersion(manifest['min_version'] as String? ?? '');
    final mandatoryByFlag = manifest['mandatory'] == true;
    final mandatoryByMinVer =
        minVersion.isNotEmpty && isNewerVersion(minVersion, currentVersion);
    final mandatoryByMarker =
        hasMandatoryMarker(releaseTitle) || hasMandatoryMarker(notes);

    return PqtUpdateInfo(
      version: latestVer,
      releaseNotes: notes,
      downloadUrl: downloadUrl,
      assetName: assetName,
      expectedSha256: expectedSha256,
      htmlUrl: (manifest['html_url'] as String?) ??
          (baseUrl.isNotEmpty ? baseUrl : null),
      mandatory: mandatoryByFlag || mandatoryByMinVer || mandatoryByMarker,
      fileSize: assetSize,
    );
  }

  static String currentPlatformKey() {
    if (isWeb) return 'web';
    if (Platform.isWindows) return 'windows_x64';
    if (Platform.isAndroid) return 'android_arm64';
    if (Platform.isMacOS) return 'macos';
    if (Platform.isLinux) return 'linux';
    return 'unknown';
  }

  static PqtUpdateInfo? buildUpdateInfo({
    required Map<String, dynamic> release,
    required String currentVersion,
    required String platform,
    Map<String, dynamic>? manifest,
    Map<String, String> sha256Map = const {},
  }) {
    final rawTag = (manifest?['version'] as String?) ??
        (release['tag_name'] as String? ?? '');
    final latestVer = normalizeVersion(rawTag);
    if (latestVer.isEmpty) return null;

    final assets = release['assets'] as List<dynamic>? ?? const [];
    final pickedAsset = pickPlatformAsset(assets, platform: platform);
    final assetName = pickedAsset?['name'] as String?;
    final downloadUrl = pickedAsset?['browser_download_url'] as String?;
    final rawSize = pickedAsset?['size'];
    final assetSize = rawSize is int ? rawSize : null;

    String? expectedSha256;
    final manifestAssets = manifest?['assets'];
    if (manifestAssets is Map<String, dynamic>) {
      final platformEntry = manifestAssets[platform];
      if (platformEntry is Map<String, dynamic>) {
        final sha = (platformEntry['sha256'] as String? ?? '').trim().toLowerCase();
        if (_isValidSha256(sha)) {
          expectedSha256 = sha;
        }
      }
    }
    if (expectedSha256 == null && assetName != null) {
      final fromSums = sha256Map[assetName.toLowerCase()];
      if (fromSums != null && _isValidSha256(fromSums)) {
        expectedSha256 = fromSums;
      }
    }

    final releaseTitle = (release['name'] as String? ?? '').trim();
    final manifestNotes = (manifest?['release_notes'] as String? ?? '').trim();
    final releaseBody = (release['body'] as String? ?? '').trim();
    final notes = manifestNotes.isNotEmpty ? manifestNotes : releaseBody;

    final minVersion = normalizeVersion(manifest?['min_version'] as String? ?? '');
    final mandatoryByFlag = manifest?['mandatory'] == true;
    final mandatoryByMinVer =
        minVersion.isNotEmpty && isNewerVersion(minVersion, currentVersion);
    final mandatoryByMarker = hasMandatoryMarker(releaseTitle) ||
        hasMandatoryMarker(notes);

    return PqtUpdateInfo(
      version: latestVer,
      releaseNotes: notes,
      downloadUrl: downloadUrl,
      assetName: assetName,
      expectedSha256: expectedSha256,
      htmlUrl: release['html_url'] as String?,
      mandatory: mandatoryByFlag || mandatoryByMinVer || mandatoryByMarker,
      fileSize: assetSize,
    );
  }

  static String normalizeVersion(String raw) {
    return raw.trim().replaceFirst(RegExp(r'^[vV]'), '');
  }

  static bool hasMandatoryMarker(String text) {
    final upper = text.toUpperCase();
    return upper.contains('[REQUIRED]') ||
        upper.contains('[MANDATORY]') ||
        upper.contains('[BẮT BUỘC]') ||
        upper.contains('[BAT BUOC]');
  }

  static bool isNewerVersion(String latest, String current) {
    final lParts = normalizeVersion(latest)
        .split(RegExp(r'[^0-9]+'))
        .where((s) => s.isNotEmpty)
        .map(int.parse)
        .toList();
    final cParts = normalizeVersion(current)
        .split(RegExp(r'[^0-9]+'))
        .where((s) => s.isNotEmpty)
        .map(int.parse)
        .toList();
    final maxLen = lParts.length > cParts.length ? lParts.length : cParts.length;
    for (int i = 0; i < maxLen; i++) {
      final l = i < lParts.length ? lParts[i] : 0;
      final c = i < cParts.length ? cParts[i] : 0;
      if (l > c) return true;
      if (l < c) return false;
    }
    return false;
  }

  static Map<String, String> parseSha256Sums(String text) {
    final result = <String, String>{};
    for (final rawLine in text.split(RegExp(r'\r?\n'))) {
      final line = rawLine.trim();
      if (line.isEmpty || line.startsWith('#')) continue;
      final match = RegExp(r'^([a-fA-F0-9]{64})\s+\*?(.+)$').firstMatch(line);
      if (match != null) {
        final hash = match.group(1)!.toLowerCase();
        final filePath = match.group(2)!.trim();
        final baseName = filePath.split(RegExp(r'[/\\]')).last.toLowerCase();
        result[baseName] = hash;
      }
    }
    return result;
  }

  static bool _isValidSha256(String value) {
    return RegExp(r'^[a-fA-F0-9]{64}$').hasMatch(value);
  }

  static Map<String, dynamic>? _findAssetByName(
    List<dynamic> assets,
    String targetLowerName,
  ) {
    for (final raw in assets) {
      if (raw is! Map<String, dynamic>) continue;
      final name = (raw['name'] as String? ?? '').trim().toLowerCase();
      if (name == targetLowerName) return raw;
    }
    return null;
  }

  static Map<String, dynamic>? pickPlatformAsset(
    List<dynamic> assets, {
    required String platform,
  }) {
    for (final raw in assets) {
      if (raw is! Map<String, dynamic>) continue;
      final name = (raw['name'] as String? ?? '').toLowerCase();
      if (platform == 'windows_x64' &&
          name.endsWith('.exe') &&
          name.contains('x86_64')) {
        return raw;
      }
      if (platform == 'android_arm64' &&
          name.endsWith('.apk') &&
          (name.contains('aarch64') ||
              name.contains('arm64') ||
              name.contains('universal'))) {
        return raw;
      }
      if (platform == 'macos' && name.endsWith('.dmg')) {
        return raw;
      }
      if (platform == 'linux' &&
          (name.endsWith('.deb') || name.endsWith('.appimage'))) {
        return raw;
      }
    }
    // Fallback: bat ky file .exe hoac .apk nao
    for (final raw in assets) {
      if (raw is! Map<String, dynamic>) continue;
      final name = (raw['name'] as String? ?? '').toLowerCase();
      if (platform == 'windows_x64' && name.endsWith('.exe')) return raw;
      if (platform == 'android_arm64' && name.endsWith('.apk')) return raw;
    }
    return null;
  }

  static Future<Map<String, dynamic>?> _fetchJson(
    String url, {
    String? accept,
  }) async {
    final text = await _fetchText(url, accept: accept);
    if (text == null) return null;
    try {
      final decoded = jsonDecode(text);
      return decoded is Map<String, dynamic> ? decoded : null;
    } catch (_) {
      return null;
    }
  }

  static Future<String?> _fetchText(
    String url, {
    String? accept,
  }) async {
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 10);
    try {
      final req = await client.getUrl(Uri.parse(url));
      req.headers.set('User-Agent', 'PQT-Desk-Updater/$currentVersion');
      if (accept != null) {
        req.headers.set('Accept', accept);
      }
      final res = await req.close().timeout(const Duration(seconds: 12));
      if (res.statusCode != 200) return null;
      return await res.transform(utf8.decoder).join();
    } catch (_) {
      return null;
    } finally {
      client.close(force: true);
    }
  }

  static void _showInfoSnack(BuildContext context, String msg) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(msg),
        backgroundColor: brandTeal,
        behavior: SnackBarBehavior.floating,
      ),
    );
  }
}

/// The thong bao nho gon o cot trai Trang chu khi co ban cap nhat moi.
class PqtUpdateBannerCard extends StatelessWidget {
  const PqtUpdateBannerCard({Key? key}) : super(key: key);

  @override
  Widget build(BuildContext context) {
    if (isWeb) return const SizedBox.shrink();
    return ValueListenableBuilder<PqtUpdateInfo?>(
      valueListenable: PqtUpdater.availableUpdate,
      builder: (context, info, _) {
        if (info == null) return const SizedBox.shrink();
        final isMandatory = info.mandatory;
        return Container(
          margin: const EdgeInsets.only(top: 10, bottom: 4),
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(
            gradient: LinearGradient(
              colors: isMandatory
                  ? const [Color(0xFF004D47), Color(0xFF006B61)]
                  : const [PqtUpdater.brandTeal, PqtUpdater.brandTealLight],
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
            ),
            borderRadius: BorderRadius.circular(10),
            border: Border.all(
              color: isMandatory
                  ? PqtUpdater.brandGold
                  : PqtUpdater.brandGold.withOpacity(0.55),
              width: isMandatory ? 1.5 : 1.0,
            ),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                children: [
                  const Icon(
                    Icons.system_update_alt_rounded,
                    color: PqtUpdater.brandGold,
                    size: 16,
                  ),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      isMandatory ? 'Cập nhật bắt buộc' : 'Có phiên bản mới',
                      style: const TextStyle(
                        color: Colors.white,
                        fontWeight: FontWeight.bold,
                        fontSize: 12,
                      ),
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 4),
              Text(
                '${PqtUpdater.appName} v${info.version} đã sẵn sàng.',
                style: const TextStyle(
                  color: Color(0xFFE0F2F1),
                  fontSize: 11,
                ),
              ),
              const SizedBox(height: 8),
              SizedBox(
                width: double.infinity,
                child: ElevatedButton(
                  onPressed: () => PqtUpdater.openAvailableUpdateDialog(context),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: PqtUpdater.brandGold,
                    foregroundColor: PqtUpdater.brandTealDark,
                    padding: const EdgeInsets.symmetric(vertical: 6),
                    minimumSize: const Size(0, 30),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(6),
                    ),
                  ),
                  child: const Text(
                    'Cập nhật ngay',
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700),
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

/// Muc kiem tra & cau hinh cap nhat hien thi trong Cai dat -> Gioi thieu.
class PqtUpdateSettingsSection extends StatefulWidget {
  const PqtUpdateSettingsSection({Key? key}) : super(key: key);

  @override
  State<PqtUpdateSettingsSection> createState() =>
      _PqtUpdateSettingsSectionState();
}

class _PqtUpdateSettingsSectionState extends State<PqtUpdateSettingsSection> {
  late bool _autoCheck;

  @override
  void initState() {
    super.initState();
    _autoCheck = PqtUpdater.isAutoCheckEnabled();
  }

  @override
  Widget build(BuildContext context) {
    if (isWeb) return const SizedBox.shrink();
    return Container(
      margin: const EdgeInsets.symmetric(vertical: 10),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: PqtUpdater.brandTeal.withOpacity(0.08),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: PqtUpdater.brandTeal.withOpacity(0.25)),
      ),
      child: ValueListenableBuilder<PqtUpdateStatus>(
        valueListenable: PqtUpdater.status,
        builder: (context, currentStatus, _) {
          return ValueListenableBuilder<PqtUpdateInfo?>(
            valueListenable: PqtUpdater.availableUpdate,
            builder: (context, info, __) {
              final isChecking = currentStatus == PqtUpdateStatus.checking;
              String statusLabel;
              Color statusColor;

              if (isChecking) {
                statusLabel = 'Đang kiểm tra phiên bản mới...';
                statusColor = PqtUpdater.brandTealLight;
              } else if (info != null) {
                statusLabel = info.mandatory
                    ? 'Có bản cập nhật bắt buộc: v${info.version}'
                    : 'Có bản cập nhật mới: v${info.version}';
                statusColor = PqtUpdater.brandGold;
              } else if (currentStatus == PqtUpdateStatus.upToDate) {
                statusLabel =
                    'Đang sử dụng phiên bản mới nhất (v${PqtUpdater.currentVersion}).';
                statusColor = PqtUpdater.brandTealLight;
              } else if (currentStatus == PqtUpdateStatus.error) {
                statusLabel = PqtUpdater.lastError.value ??
                    'Không thể kiểm tra cập nhật lúc này.';
                statusColor = Colors.orangeAccent;
              } else {
                statusLabel =
                    'Phiên bản hiện tại: ${PqtUpdater.appName} v${PqtUpdater.currentVersion}';
                statusColor = Theme.of(context).textTheme.bodySmall?.color ??
                    Colors.grey;
              }

              return Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      const Icon(
                        Icons.system_update_alt_rounded,
                        color: PqtUpdater.brandTealLight,
                        size: 20,
                      ),
                      const SizedBox(width: 8),
                      const Expanded(
                        child: Text(
                          'Cập nhật phần mềm PQT Desk',
                          style: TextStyle(
                            fontWeight: FontWeight.w700,
                            fontSize: 14,
                          ),
                        ),
                      ),
                      if (info != null)
                        ElevatedButton.icon(
                          onPressed: () =>
                              PqtUpdater.openAvailableUpdateDialog(context),
                          style: ElevatedButton.styleFrom(
                            backgroundColor: PqtUpdater.brandGold,
                            foregroundColor: PqtUpdater.brandTealDark,
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(8),
                            ),
                          ),
                          icon: const Icon(Icons.download_rounded, size: 16),
                          label: const Text(
                            'Cập nhật ngay',
                            style: TextStyle(fontWeight: FontWeight.w700),
                          ),
                        )
                      else
                        ElevatedButton.icon(
                          onPressed: isChecking
                              ? null
                              : () => PqtUpdater.checkForUpdate(
                                    context,
                                    silent: false,
                                  ),
                          style: ElevatedButton.styleFrom(
                            backgroundColor: PqtUpdater.brandTeal,
                            foregroundColor: Colors.white,
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(8),
                            ),
                          ),
                          icon: isChecking
                              ? const SizedBox(
                                  width: 14,
                                  height: 14,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                    color: Colors.white,
                                  ),
                                )
                              : const Icon(Icons.refresh_rounded, size: 16),
                          label: Text(
                            isChecking ? 'Đang kiểm tra...' : 'Kiểm tra cập nhật',
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(height: 6),
                  Text(
                    statusLabel,
                    style: TextStyle(fontSize: 12.5, color: statusColor),
                  ),
                  const SizedBox(height: 8),
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          'Tự động kiểm tra cập nhật khi mở ứng dụng',
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                      ),
                      Switch(
                        value: _autoCheck,
                        activeColor: PqtUpdater.brandTealLight,
                        onChanged: (val) async {
                          setState(() => _autoCheck = val);
                          await PqtUpdater.setAutoCheckEnabled(val);
                        },
                      ),
                    ],
                  ),
                ],
              );
            },
          );
        },
      ),
    );
  }
}

/// Thanh hien thi phien ban & nut Kiem tra cap nhat o goc trai duoi Trang chu.
class PqtHomeVersionFooter extends StatelessWidget {
  const PqtHomeVersionFooter({Key? key}) : super(key: key);

  @override
  Widget build(BuildContext context) {
    if (isWeb) return const SizedBox.shrink();
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;
    final mutedColor =
        theme.textTheme.bodySmall?.color?.withOpacity(0.75) ?? Colors.grey;

    return ValueListenableBuilder<PqtUpdateStatus>(
      valueListenable: PqtUpdater.status,
      builder: (context, status, _) {
        return ValueListenableBuilder<PqtUpdateInfo?>(
          valueListenable: PqtUpdater.availableUpdate,
          builder: (context, info, __) {
            final isChecking = status == PqtUpdateStatus.checking;
            final hasUpdate = info != null;

            return Container(
              width: double.infinity,
              decoration: BoxDecoration(
                border: Border(
                  top: BorderSide(
                    color: theme.dividerColor.withOpacity(isDark ? 0.25 : 0.4),
                    width: 1,
                  ),
                ),
              ),
              padding: const EdgeInsets.fromLTRB(16, 8, 12, 10),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          '${PqtUpdater.appName} v${PqtUpdater.currentVersion}',
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 11.5,
                            fontWeight: FontWeight.w600,
                            color: mutedColor,
                          ),
                        ),
                      ),
                      if (hasUpdate)
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 5,
                            vertical: 1.5,
                          ),
                          decoration: BoxDecoration(
                            color: PqtUpdater.brandGold.withOpacity(0.22),
                            borderRadius: BorderRadius.circular(4),
                            border: Border.all(
                              color: PqtUpdater.brandGold.withOpacity(0.6),
                              width: 0.7,
                            ),
                          ),
                          child: Text(
                            'Mới',
                            style: TextStyle(
                              fontSize: 9.5,
                              fontWeight: FontWeight.w700,
                              color: isDark
                                  ? PqtUpdater.brandGold
                                  : PqtUpdater.brandTealDark,
                            ),
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(height: 5),
                  SizedBox(
                    width: double.infinity,
                    child: Material(
                      color: Colors.transparent,
                      child: InkWell(
                        borderRadius: BorderRadius.circular(6),
                        onTap: isChecking
                            ? null
                            : () {
                                if (hasUpdate) {
                                  PqtUpdater.openAvailableUpdateDialog(context);
                                } else {
                                  PqtUpdater.checkForUpdate(
                                    context,
                                    silent: false,
                                  );
                                }
                              },
                        child: Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 8,
                            vertical: 6,
                          ),
                          decoration: BoxDecoration(
                            color: hasUpdate
                                ? PqtUpdater.brandGold.withOpacity(0.16)
                                : PqtUpdater.brandTeal.withOpacity(
                                    isDark ? 0.22 : 0.1,
                                  ),
                            borderRadius: BorderRadius.circular(6),
                            border: Border.all(
                              color: hasUpdate
                                  ? PqtUpdater.brandGold.withOpacity(0.55)
                                  : PqtUpdater.brandTealLight.withOpacity(0.45),
                              width: 0.8,
                            ),
                          ),
                          child: Row(
                            mainAxisAlignment: MainAxisAlignment.center,
                            children: [
                              if (isChecking)
                                const SizedBox(
                                  width: 12,
                                  height: 12,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 1.8,
                                    color: PqtUpdater.brandTealLight,
                                  ),
                                )
                              else
                                Icon(
                                  hasUpdate
                                      ? Icons.system_update_alt_rounded
                                      : Icons.refresh_rounded,
                                  size: 14,
                                  color: hasUpdate
                                      ? (isDark
                                          ? PqtUpdater.brandGold
                                          : PqtUpdater.brandTealDark)
                                      : PqtUpdater.brandTealLight,
                                ),
                              const SizedBox(width: 6),
                              Flexible(
                                child: Text(
                                  isChecking
                                      ? 'Đang kiểm tra...'
                                      : (hasUpdate
                                          ? 'Cập nhật v${info.version}'
                                          : 'Kiểm tra cập nhật'),
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(
                                    fontSize: 11.5,
                                    fontWeight: FontWeight.w600,
                                    color: hasUpdate
                                        ? (isDark
                                            ? PqtUpdater.brandGold
                                            : PqtUpdater.brandTealDark)
                                        : (isDark
                                            ? const Color(0xFF80CBC4)
                                            : PqtUpdater.brandTeal),
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            );
          },
        );
      },
    );
  }
}

class _PqtUpdateDialog extends StatefulWidget {
  final PqtUpdateInfo info;

  const _PqtUpdateDialog({required this.info});

  @override
  State<_PqtUpdateDialog> createState() => _PqtUpdateDialogState();
}

class _PqtUpdateDialogState extends State<_PqtUpdateDialog> {
  bool _downloading = false;
  bool _cancelled = false;
  double _progress = 0.0;
  String _statusText = '';
  String? _errorText;
  HttpClient? _activeClient;

  late final bool _isWindowsInstalled;
  bool _installSystemOnPortable = false;

  @override
  void initState() {
    super.initState();
    bool installed = false;
    if (!isWeb && Platform.isWindows) {
      try {
        installed = bind.mainIsInstalled();
      } catch (_) {
        installed = false;
      }
    }
    _isWindowsInstalled = installed;
  }

  @override
  void dispose() {
    _cancelled = true;
    _activeClient?.close(force: true);
    super.dispose();
  }

  void _cancelDownload() {
    _cancelled = true;
    _activeClient?.close(force: true);
    _activeClient = null;
    if (mounted) {
      setState(() {
        _downloading = false;
        _progress = 0.0;
        _statusText = '';
        _errorText = 'Đã hủy tải bản cập nhật.';
      });
    }
  }

  Future<void> _startUpdate() async {
    final info = widget.info;
    final url = info.downloadUrl;

    // Tren Android: mo trinh duyet tai truc tiep APK de he thong ho tro cai dat
    if (!isWeb && Platform.isAndroid) {
      final targetUrl = (url != null && url.isNotEmpty) ? url : info.htmlUrl;
      if (targetUrl != null && targetUrl.isNotEmpty) {
        await launchUrlString(targetUrl, mode: LaunchMode.externalApplication);
      }
      if (!info.mandatory && mounted) {
        Navigator.of(context).pop();
      }
      return;
    }

    if (url == null || url.isEmpty) {
      if (mounted) {
        setState(() {
          _downloading = false;
          _errorText =
              'Chưa tìm thấy tệp cài đặt cho máy này trên máy chủ cập nhật. Vui lòng thử lại sau ít phút.';
        });
      }
      return;
    }

    setState(() {
      _downloading = true;
      _cancelled = false;
      _progress = 0.0;
      _errorText = null;
      _statusText = 'Đang tải bản cập nhật v${info.version}...';
    });

    final client = HttpClient()..connectionTimeout = const Duration(seconds: 15);
    _activeClient = client;

    final fileName = info.assetName ?? 'PQT-Desk-v${info.version}.exe';
    final savePath = '${Directory.systemTemp.path}${Platform.pathSeparator}$fileName';
    final partPath = '$savePath.part';
    final partFile = File(partPath);
    final finalFile = File(savePath);
    IOSink? sink;

    try {
      if (await partFile.exists()) {
        await partFile.delete();
      }

      final req = await client.getUrl(Uri.parse(url));
      req.headers.set('User-Agent', 'PQT-Desk-Updater/${PqtUpdater.currentVersion}');
      final res = await req.close();

      if (res.statusCode != 200) {
        throw Exception('Máy chủ trả về mã lỗi HTTP ${res.statusCode}');
      }

      final totalBytes = res.contentLength > 0 ? res.contentLength : (info.fileSize ?? -1);
      int received = 0;
      final shaSink = PqtSha256Sink();
      sink = partFile.openWrite();

      await for (final chunk in res) {
        if (_cancelled) {
          throw _DownloadCancelledException();
        }
        sink.add(chunk);
        shaSink.add(chunk);
        received += chunk.length;
        if (mounted) {
          final mbDone = (received / (1024 * 1024)).toStringAsFixed(1);
          if (totalBytes > 0) {
            final mbTotal = (totalBytes / (1024 * 1024)).toStringAsFixed(1);
            setState(() {
              _progress = (received / totalBytes).clamp(0.0, 1.0);
              _statusText =
                  'Đang tải... $mbDone MB / $mbTotal MB (${(_progress * 100).toStringAsFixed(0)}%)';
            });
          } else {
            setState(() {
              _statusText = 'Đang tải... $mbDone MB';
            });
          }
        }
      }

      await sink.flush();
      await sink.close();
      sink = null;

      if (_cancelled) {
        throw _DownloadCancelledException();
      }

      if (info.expectedSha256 != null) {
        if (mounted) {
          setState(() {
            _progress = 1.0;
            _statusText = 'Đang kiểm tra toàn vẹn tệp (SHA-256)...';
          });
        }
        final actualSha = shaSink.digestHex();
        if (actualSha.toLowerCase() != info.expectedSha256!.toLowerCase()) {
          await _safeDelete(partFile);
          throw Exception(
            'Tệp tải về không khớp mã kiểm tra SHA-256. Vui lòng thử lại.',
          );
        }
      }

      if (await finalFile.exists()) {
        await finalFile.delete();
      }
      await partFile.rename(savePath);

      if (mounted) {
        setState(() {
          _progress = 1.0;
          _statusText = Platform.isWindows && _isWindowsInstalled
              ? 'Tải xong! Đang tự động cài đặt và khởi động lại ${PqtUpdater.appName}...'
              : 'Tải xong! Đang mở bản cập nhật mới...';
        });
      }

      await _applyDownloadedUpdate(savePath);
    } on _DownloadCancelledException {
      await _safeClose(sink);
      await _safeDelete(partFile);
    } catch (e) {
      await _safeClose(sink);
      await _safeDelete(partFile);
      if (mounted && !_cancelled) {
        setState(() {
          _downloading = false;
          _errorText = 'Không thể cập nhật: $e';
        });
      }
    } finally {
      _activeClient = null;
      client.close(force: true);
    }
  }

  Future<void> _applyDownloadedUpdate(String installerPath) async {
    if (Platform.isWindows) {
      if (_isWindowsInstalled) {
        // Dung co che --update goc cua RustDesk/PQT Desk:
        // tu dong dung service + ban cu, ghi de thu muc cai dat, khoi dong lai service,
        // tray icon va tu mo lai cua so chinh ma nguoi dung khong can thao tac them.
        final launched = await _launchElevatedWindowsInstaller(
          installerPath,
          '--update',
        );
        if (!launched) {
          if (mounted) {
            setState(() {
              _downloading = false;
              _errorText =
                  'Bạn đã hủy cấp quyền quản trị (UAC). Bấm "Cập nhật ngay" để thử lại.';
            });
          }
          return;
        }
        // Giu cua so chinh mo them 1 chut de --update nhan dien session cua so chinh
        // va tu dong mo lai sau khi cai dat xong (ban --update se tu dong dong app cu).
        if (mounted) {
          setState(() {
            _statusText =
                'Đang cài đặt phiên bản mới, ${PqtUpdater.appName} sẽ tự khởi động lại...';
          });
        }
        return;
      }

      if (_installSystemOnPortable) {
        final launched = await _launchElevatedWindowsInstaller(
          installerPath,
          '--install',
        );
        if (!launched) {
          if (mounted) {
            setState(() {
              _downloading = false;
              _errorText =
                  'Bạn đã hủy cấp quyền quản trị (UAC). Bấm "Cập nhật ngay" để thử lại.';
            });
          }
          return;
        }
        await _closeSubWindowsSafely();
        await Future.delayed(const Duration(milliseconds: 500));
        exit(0);
      }

      // Ban Portable: mo truc tiep file .exe moi tai ve va dong ban cu
      await Process.start(
        installerPath,
        const [],
        mode: ProcessStartMode.detached,
      );
      await _closeSubWindowsSafely();
      await Future.delayed(const Duration(milliseconds: 500));
      exit(0);
    } else if (Platform.isMacOS) {
      await Process.start('open', [installerPath], mode: ProcessStartMode.detached);
      if (!widget.info.mandatory && mounted) Navigator.of(context).pop();
    } else if (Platform.isLinux) {
      await Process.start(
        'xdg-open',
        [installerPath],
        mode: ProcessStartMode.detached,
      );
      if (!widget.info.mandatory && mounted) Navigator.of(context).pop();
    } else {
      if (mounted) {
        setState(() {
          _statusText = 'Đã tải về: $installerPath. Hãy mở tệp để cài đặt.';
          _downloading = false;
        });
      }
    }
  }

  /// Khoi chay trinh cai dat voi UAC (RunAs) va kiem tra xem nguoi dung co dong y hay huy UAC.
  Future<bool> _launchElevatedWindowsInstaller(
    String installerPath,
    String argument,
  ) async {
    final escapedPath = installerPath.replaceAll("'", "''");
    final escapedArg = argument.replaceAll("'", "''");
    final result = await Process.run('powershell', [
      '-NoProfile',
      '-Command',
      "try { Start-Process -FilePath '$escapedPath' -ArgumentList '$escapedArg' -Verb RunAs -ErrorAction Stop; exit 0 } catch { exit 1 }",
    ]);
    return result.exitCode == 0;
  }

  Future<void> _closeSubWindowsSafely() async {
    try {
      await rustDeskWinManager.closeAllSubWindows();
    } catch (_) {}
  }

  Future<void> _safeClose(IOSink? sink) async {
    if (sink == null) return;
    try {
      await sink.close();
    } catch (_) {}
  }

  Future<void> _safeDelete(File file) async {
    try {
      if (await file.exists()) {
        await file.delete();
      }
    } catch (_) {}
  }

  @override
  Widget build(BuildContext context) {
    final info = widget.info;
    final isMandatory = info.mandatory;

    return PopScope(
      canPop: !isMandatory && !_downloading,
      child: AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        titlePadding: EdgeInsets.zero,
        title: Container(
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 16),
          decoration: const BoxDecoration(
            color: PqtUpdater.brandTeal,
            borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
          ),
          child: Row(
            children: [
              const Icon(
                Icons.system_update_alt_rounded,
                color: PqtUpdater.brandGold,
                size: 28,
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            isMandatory
                                ? 'Cập nhật bắt buộc — ${PqtUpdater.appName}'
                                : 'Có phiên bản mới — ${PqtUpdater.appName}',
                            style: const TextStyle(
                              color: Colors.white,
                              fontSize: 15.5,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                        ),
                        if (isMandatory)
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 8,
                              vertical: 2,
                            ),
                            decoration: BoxDecoration(
                              color: PqtUpdater.brandGold,
                              borderRadius: BorderRadius.circular(12),
                            ),
                            child: const Text(
                              'BẮT BUỘC',
                              style: TextStyle(
                                color: PqtUpdater.brandTealDark,
                                fontSize: 10,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                          ),
                      ],
                    ),
                    const SizedBox(height: 2),
                    Text(
                      'v${PqtUpdater.currentVersion}  ->  v${info.version}',
                      style: const TextStyle(
                        color: Color(0xFFE0F2F1),
                        fontSize: 12,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
        content: SizedBox(
          width: 420,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (isMandatory) ...[
                Container(
                  width: double.infinity,
                  margin: const EdgeInsets.only(bottom: 10),
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(
                    color: PqtUpdater.brandGold.withOpacity(0.14),
                    borderRadius: BorderRadius.circular(8),
                    border: Border.all(
                      color: PqtUpdater.brandGold.withOpacity(0.6),
                    ),
                  ),
                  child: const Row(
                    children: [
                      Icon(
                        Icons.warning_amber_rounded,
                        color: PqtUpdater.brandGold,
                        size: 18,
                      ),
                      SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          'Phiên bản này chứa cập nhật quan trọng. Vui lòng cập nhật để tiếp tục sử dụng.',
                          style: TextStyle(fontSize: 12),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
              if (info.releaseNotes.isNotEmpty) ...[
                const Text(
                  'Nội dung cập nhật:',
                  style: TextStyle(fontWeight: FontWeight.w600, fontSize: 13),
                ),
                const SizedBox(height: 6),
                Container(
                  constraints: const BoxConstraints(maxHeight: 160),
                  width: double.infinity,
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(
                    color: Theme.of(context)
                        .colorScheme
                        .surfaceContainerHighest
                        .withOpacity(0.5),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: SingleChildScrollView(
                    child: Text(
                      info.releaseNotes,
                      style: const TextStyle(fontSize: 12.5),
                    ),
                  ),
                ),
                const SizedBox(height: 10),
              ],
              if (!isWeb &&
                  Platform.isWindows &&
                  !_isWindowsInstalled &&
                  !_downloading) ...[
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 6,
                  ),
                  decoration: BoxDecoration(
                    color: PqtUpdater.brandTeal.withOpacity(0.08),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: Row(
                    children: [
                      Checkbox(
                        value: _installSystemOnPortable,
                        activeColor: PqtUpdater.brandTeal,
                        onChanged: (v) {
                          setState(() => _installSystemOnPortable = v ?? false);
                        },
                      ),
                      const Expanded(
                        child: Text(
                          'Cài đặt vào hệ thống (mặc định sẽ chạy thẳng bản Portable mới)',
                          style: TextStyle(fontSize: 12),
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 8),
              ],
              if (!isWeb && Platform.isWindows && _isWindowsInstalled && !_downloading)
                const Text(
                  'Ứng dụng sẽ tự động tải, cài đè và khởi động lại ngay sau khi bạn xác nhận.',
                  style: TextStyle(fontSize: 12, color: Colors.grey),
                ),
              if (info.expectedSha256 != null && !_downloading) ...[
                const SizedBox(height: 6),
                Row(
                  children: [
                    Icon(
                      Icons.verified_user_outlined,
                      size: 14,
                      color: PqtUpdater.brandTealLight,
                    ),
                    const SizedBox(width: 4),
                    const Text(
                      'Tự động xác thực toàn vẹn SHA-256 trước khi cài đặt',
                      style: TextStyle(fontSize: 11, color: Colors.grey),
                    ),
                  ],
                ),
              ],
              if (_downloading) ...[
                const SizedBox(height: 6),
                LinearProgressIndicator(
                  value: _progress > 0 ? _progress : null,
                  color: PqtUpdater.brandTeal,
                  backgroundColor: PqtUpdater.brandTeal.withOpacity(0.15),
                  minHeight: 8,
                  borderRadius: BorderRadius.circular(4),
                ),
                const SizedBox(height: 8),
                Text(_statusText, style: const TextStyle(fontSize: 12)),
              ],
              if (_errorText != null) ...[
                const SizedBox(height: 8),
                Text(
                  _errorText!,
                  style: const TextStyle(color: Colors.redAccent, fontSize: 12),
                ),
              ],
            ],
          ),
        ),
        actions: [
          if (_downloading)
            TextButton(
              onPressed: _cancelDownload,
              child: const Text('Hủy tải'),
            ),
          if (!_downloading && !isMandatory) ...[
            TextButton(
              onPressed: () async {
                await PqtUpdater.setSkippedVersion(info.version);
                if (context.mounted) Navigator.of(context).pop();
              },
              child: const Text('Bỏ qua phiên bản này'),
            ),
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: const Text('Để sau'),
            ),
          ],
          ElevatedButton.icon(
            onPressed: _downloading ? null : _startUpdate,
            style: ElevatedButton.styleFrom(
              backgroundColor: PqtUpdater.brandTeal,
              foregroundColor: Colors.white,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(10),
              ),
              padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 10),
            ),
            icon: const Icon(Icons.download_rounded, size: 18),
            label: Text(_downloading ? 'Đang cập nhật...' : 'Cập nhật ngay'),
          ),
        ],
      ),
    );
  }
}

class _DownloadCancelledException implements Exception {}
