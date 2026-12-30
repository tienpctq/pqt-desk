import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';

/// PQT Desk Auto-Updater
/// Tu dong kiem tra phien ban moi tu GitHub Releases cua repo rieng,
/// hien thi thong bao va tai + tu dong cai dat khi nguoi dung bam "Cap nhat ngay".
class PqtUpdater {
  // Cac hang so nay duoc tu dong dien khi build tren GitHub Actions
  static const String appName = '__PQT_APP_NAME__';
  static const String currentVersion = '__PQT_APP_VERSION__';
  static const String githubRepo = '__PQT_GITHUB_REPO__';

  static const Color brandTeal = Color(0xFF006B61);
  static const Color brandTealDark = Color(0xFF003E3A);
  static const Color brandGold = Color(0xFFF5B400);

  static bool _checkedThisSession = false;

  /// Kiem tra phien ban moi.
  /// [silent] = true khi tu dong kiem tra luc mo app (khong bao popup neu dang la ban moi nhat).
  static Future<void> checkForUpdate(
    BuildContext context, {
    bool silent = true,
  }) async {
    if (silent && _checkedThisSession) return;
    if (githubRepo.isEmpty || githubRepo.startsWith('__')) {
      if (!silent && context.mounted) {
        _showInfoSnack(context, 'Chưa cấu hình kho GitHub cập nhật.');
      }
      return;
    }
    _checkedThisSession = true;

    try {
      final release = await _fetchLatestRelease();
      if (release == null) {
        if (!silent && context.mounted) {
          _showInfoSnack(context, 'Không thể kiểm tra phiên bản mới lúc này.');
        }
        return;
      }

      final latestTag = (release['tag_name'] as String? ?? '').trim();
      final latestVer = latestTag.replaceFirst(RegExp(r'^[vV]'), '');
      if (latestVer.isEmpty) return;

      if (_isNewerVersion(latestVer, currentVersion)) {
        final asset = _pickPlatformAsset(release['assets'] as List<dynamic>? ?? []);
        final notes = (release['body'] as String? ?? '').trim();
        if (context.mounted) {
          await _showUpdateDialog(
            context,
            latestVersion: latestVer,
            releaseNotes: notes,
            downloadUrl: asset?['browser_download_url'] as String?,
            assetName: asset?['name'] as String?,
            htmlUrl: release['html_url'] as String?,
          );
        }
      } else if (!silent && context.mounted) {
        _showInfoSnack(
          context,
          '$appName đang ở phiên bản mới nhất (v$currentVersion).',
        );
      }
    } catch (e) {
      debugPrint('[PqtUpdater] Check update error: $e');
      if (!silent && context.mounted) {
        _showInfoSnack(context, 'Lỗi kết nối khi kiểm tra cập nhật.');
      }
    }
  }

  static Future<Map<String, dynamic>?> _fetchLatestRelease() async {
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 10);
    try {
      final uri = Uri.parse(
        'https://api.github.com/repos/$githubRepo/releases/latest',
      );
      final req = await client.getUrl(uri);
      req.headers.set('User-Agent', 'PQT-Desk-Updater/$currentVersion');
      req.headers.set('Accept', 'application/vnd.github+json');
      final res = await req.close().timeout(const Duration(seconds: 12));
      if (res.statusCode != 200) return null;
      final body = await res.transform(utf8.decoder).join();
      return jsonDecode(body) as Map<String, dynamic>;
    } finally {
      client.close(force: true);
    }
  }

  static bool _isNewerVersion(String latest, String current) {
    final lParts = latest.split(RegExp(r'[^0-9]+')).where((s) => s.isNotEmpty).map(int.parse).toList();
    final cParts = current.split(RegExp(r'[^0-9]+')).where((s) => s.isNotEmpty).map(int.parse).toList();
    final maxLen = lParts.length > cParts.length ? lParts.length : cParts.length;
    for (int i = 0; i < maxLen; i++) {
      final l = i < lParts.length ? lParts[i] : 0;
      final c = i < cParts.length ? cParts[i] : 0;
      if (l > c) return true;
      if (l < c) return false;
    }
    return false;
  }

  static Map<String, dynamic>? _pickPlatformAsset(List<dynamic> assets) {
    for (final raw in assets) {
      final map = raw as Map<String, dynamic>;
      final name = (map['name'] as String? ?? '').toLowerCase();
      if (Platform.isWindows && name.endsWith('.exe') && name.contains('x86_64')) {
        return map;
      }
      if (Platform.isAndroid && name.endsWith('.apk') && (name.contains('aarch64') || name.contains('arm64') || name.contains('universal'))) {
        return map;
      }
      if (Platform.isMacOS && name.endsWith('.dmg')) {
        return map;
      }
      if (Platform.isLinux && (name.endsWith('.deb') || name.endsWith('.appimage'))) {
        return map;
      }
    }
    // Fallback: bat ky file .exe hoac .apk nao
    for (final raw in assets) {
      final map = raw as Map<String, dynamic>;
      final name = (map['name'] as String? ?? '').toLowerCase();
      if (Platform.isWindows && name.endsWith('.exe')) return map;
      if (Platform.isAndroid && name.endsWith('.apk')) return map;
    }
    return null;
  }

  static Future<void> _showUpdateDialog(
    BuildContext context, {
    required String latestVersion,
    required String releaseNotes,
    String? downloadUrl,
    String? assetName,
    String? htmlUrl,
  }) async {
    await showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => _PqtUpdateDialog(
        latestVersion: latestVersion,
        releaseNotes: releaseNotes,
        downloadUrl: downloadUrl,
        assetName: assetName,
        htmlUrl: htmlUrl,
      ),
    );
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

class _PqtUpdateDialog extends StatefulWidget {
  final String latestVersion;
  final String releaseNotes;
  final String? downloadUrl;
  final String? assetName;
  final String? htmlUrl;

  const _PqtUpdateDialog({
    required this.latestVersion,
    required this.releaseNotes,
    this.downloadUrl,
    this.assetName,
    this.htmlUrl,
  });

  @override
  State<_PqtUpdateDialog> createState() => _PqtUpdateDialogState();
}

class _PqtUpdateDialogState extends State<_PqtUpdateDialog> {
  bool _downloading = false;
  double _progress = 0.0;
  String _statusText = '';
  String? _errorText;

  Future<void> _startUpdate() async {
    final url = widget.downloadUrl;
    if (url == null || url.isEmpty) {
      if (widget.htmlUrl != null && Platform.isWindows) {
        await Process.start('cmd', ['/c', 'start', '', widget.htmlUrl!]);
      }
      if (mounted) Navigator.of(context).pop();
      return;
    }

    setState(() {
      _downloading = true;
      _progress = 0.0;
      _errorText = null;
      _statusText = 'Đang tải bản cập nhật v${widget.latestVersion}...';
    });

    final client = HttpClient()..connectionTimeout = const Duration(seconds: 15);
    try {
      final fileName = widget.assetName ?? 'PQT-Desk-v${widget.latestVersion}.exe';
      final savePath = '${Directory.systemTemp.path}${Platform.pathSeparator}$fileName';
      final outFile = File(savePath);
      if (await outFile.exists()) {
        await outFile.delete();
      }

      final uri = Uri.parse(url);
      final req = await client.getUrl(uri);
      req.headers.set('User-Agent', 'PQT-Desk-Updater/${PqtUpdater.currentVersion}');
      final res = await req.close();

      if (res.statusCode != 200) {
        throw Exception('Máy chủ trả về mã lỗi HTTP ${res.statusCode}');
      }

      final totalBytes = res.contentLength;
      int received = 0;
      final sink = outFile.openWrite();

      await for (final chunk in res) {
        sink.add(chunk);
        received += chunk.length;
        if (mounted) {
          final mbDone = (received / (1024 * 1024)).toStringAsFixed(1);
          if (totalBytes > 0) {
            final mbTotal = (totalBytes / (1024 * 1024)).toStringAsFixed(1);
            setState(() {
              _progress = received / totalBytes;
              _statusText = 'Đang tải... $mbDone MB / $mbTotal MB (${(_progress * 100).toStringAsFixed(0)}%)';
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

      if (mounted) {
        setState(() {
          _progress = 1.0;
          _statusText = 'Tải xong! Đang tiến hành cài đặt bản mới...';
        });
      }

      if (Platform.isWindows) {
        // Khoi chay trinh cai dat PQT Desk moi voi quyen UAC (tu dong cai de & khoi dong lai)
        final escaped = savePath.replaceAll("'", "''");
        await Process.start(
          'powershell',
          [
            '-NoProfile',
            '-Command',
            "Start-Process -FilePath '$escaped' -ArgumentList '--silent-install' -Verb RunAs",
          ],
          mode: ProcessStartMode.detached,
        );
        await Future.delayed(const Duration(milliseconds: 800));
        exit(0);
      } else if (Platform.isMacOS) {
        await Process.start('open', [savePath], mode: ProcessStartMode.detached);
        if (mounted) Navigator.of(context).pop();
      } else if (Platform.isLinux) {
        await Process.start('xdg-open', [savePath], mode: ProcessStartMode.detached);
        if (mounted) Navigator.of(context).pop();
      } else {
        if (mounted) {
          setState(() {
            _statusText = 'Đã tải về: $savePath. Hãy mở file để cài đặt.';
            _downloading = false;
          });
        }
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _downloading = false;
          _errorText = 'Không thể tải bản cập nhật: $e';
        });
      }
    } finally {
      client.close(force: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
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
            const Icon(Icons.system_update_alt_rounded, color: PqtUpdater.brandGold, size: 28),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'Có phiên bản mới — ${PqtUpdater.appName}',
                    style: TextStyle(
                      color: Colors.white,
                      fontSize: 16,
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                  Text(
                    'v${PqtUpdater.currentVersion}  ->  v${widget.latestVersion}',
                    style: const TextStyle(color: Color(0xFFE0F2F1), fontSize: 12),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
      content: SizedBox(
        width: 400,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (widget.releaseNotes.isNotEmpty) ...[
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
                  color: Theme.of(context).colorScheme.surfaceContainerHighest.withOpacity(0.5),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: SingleChildScrollView(
                  child: Text(widget.releaseNotes, style: const TextStyle(fontSize: 12.5)),
                ),
              ),
              const SizedBox(height: 12),
            ],
            if (_downloading) ...[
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
              Text(_errorText!, style: const TextStyle(color: Colors.redAccent, fontSize: 12)),
            ],
          ],
        ),
      ),
      actions: [
        if (!_downloading)
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: const Text('Để sau'),
          ),
        ElevatedButton.icon(
          onPressed: _downloading ? null : _startUpdate,
          style: ElevatedButton.styleFrom(
            backgroundColor: PqtUpdater.brandTeal,
            foregroundColor: Colors.white,
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
            padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 10),
          ),
          icon: const Icon(Icons.download_rounded, size: 18),
          label: Text(_downloading ? 'Đang cập nhật...' : 'Cập nhật ngay'),
        ),
      ],
    );
  }
}
