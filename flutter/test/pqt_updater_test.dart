import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_hbb/utils/pqt_updater.dart';

void main() {
  group('PqtSha256Sink', () {
    test('matches standard SHA-256 test vectors across streaming chunks', () {
      expect(
        PqtSha256Sink.hashBytes(utf8.encode('')),
        'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      );
      expect(
        PqtSha256Sink.hashBytes(utf8.encode('abc')),
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      );

      final sink = PqtSha256Sink();
      const input =
          'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq';
      for (final b in utf8.encode(input)) {
        sink.add([b]);
      }
      expect(
        sink.digestHex(),
        '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
      );
    });
  });

  group('PqtUpdater version and manifest parsing', () {
    test('compares semver versions accurately', () {
      expect(PqtUpdater.isNewerVersion('1.0.1', '1.0.0'), isTrue);
      expect(PqtUpdater.isNewerVersion('v1.2.0', '1.1.9'), isTrue);
      expect(PqtUpdater.isNewerVersion('1.0.0', '1.0.0'), isFalse);
      expect(PqtUpdater.isNewerVersion('0.9.9', '1.0.0'), isFalse);
    });

    test('parses SHA256SUMS.txt and mandatory manifest flags', () {
      const winSha =
          '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      const apkSha =
          'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

      final sums = PqtUpdater.parseSha256Sums(
        '$winSha  PQT-Desk-v1.0.2-x86_64.exe\n$apkSha *PQT-Desk-v1.0.2-android-aarch64.apk\n',
      );
      expect(sums['pqt-desk-v1.0.2-x86_64.exe'], winSha);
      expect(sums['pqt-desk-v1.0.2-android-aarch64.apk'], apkSha);

      final release = <String, dynamic>{
        'tag_name': 'v1.0.2',
        'name': 'PQT Desk v1.0.2',
        'body': 'Bug fixes',
        'html_url': 'https://github.com/tienpctq/pqt-desk/releases/tag/v1.0.2',
        'assets': [
          {
            'name': 'PQT-Desk-v1.0.2-x86_64.exe',
            'browser_download_url': 'https://example.com/win.exe',
            'size': 123456,
          },
          {
            'name': 'PQT-Desk-v1.0.2-android-aarch64.apk',
            'browser_download_url': 'https://example.com/app.apk',
            'size': 654321,
          },
        ],
      };

      final infoMandatory = PqtUpdater.buildUpdateInfo(
        release: release,
        currentVersion: '1.0.0',
        platform: 'windows_x64',
        manifest: {
          'version': '1.0.2',
          'mandatory': true,
          'release_notes': 'Security patch',
          'assets': {
            'windows_x64': {'name': 'PQT-Desk-v1.0.2-x86_64.exe', 'sha256': winSha},
          },
        },
      );
      expect(infoMandatory, isNotNull);
      expect(infoMandatory!.mandatory, isTrue);
      expect(infoMandatory.expectedSha256, winSha);
      expect(infoMandatory.downloadUrl, 'https://example.com/win.exe');
      expect(infoMandatory.releaseNotes, 'Security patch');

      final infoByMinVersion = PqtUpdater.buildUpdateInfo(
        release: release,
        currentVersion: '1.0.0',
        platform: 'android_arm64',
        manifest: {'version': '1.0.2', 'mandatory': false, 'min_version': '1.0.1'},
        sha256Map: sums,
      );
      expect(infoByMinVersion, isNotNull);
      expect(infoByMinVersion!.mandatory, isTrue);
      expect(infoByMinVersion.expectedSha256, apkSha);
      expect(infoByMinVersion.downloadUrl, 'https://example.com/app.apk');

      final infoOptional = PqtUpdater.buildUpdateInfo(
        release: release,
        currentVersion: '1.0.1',
        platform: 'windows_x64',
        manifest: {'version': '1.0.2', 'mandatory': false, 'min_version': '1.0.1'},
        sha256Map: sums,
      );
      expect(infoOptional, isNotNull);
      expect(infoOptional!.mandatory, isFalse);
      expect(infoOptional.expectedSha256, winSha);
    });

    test('builds update info from direct Cloudflare Worker manifest', () {
      const winSha =
          'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      final info = PqtUpdater.buildUpdateInfoFromManifest(
        manifest: {
          'version': '1.0.2',
          'tag_name': 'v1.0.2',
          'mandatory': true,
          'release_notes': 'Proxy update test',
          'assets': {
            'windows_x64': {
              'name': 'PQT-Desk-v1.0.2-x86_64.exe',
              'sha256': winSha,
              'size': 25000000,
              'download_url':
                  'https://update-remote.pctq.id.vn/download/v1.0.2/PQT-Desk-v1.0.2-x86_64.exe',
            },
          },
        },
        currentVersion: '1.0.1',
        platform: 'windows_x64',
        baseUrl: 'https://update-remote.pctq.id.vn',
      );
      expect(info, isNotNull);
      expect(info!.version, '1.0.2');
      expect(info.mandatory, isTrue);
      expect(info.expectedSha256, winSha);
      expect(
        info.downloadUrl,
        'https://update-remote.pctq.id.vn/download/v1.0.2/PQT-Desk-v1.0.2-x86_64.exe',
      );
      expect(info.fileSize, 25000000);
    });
  });
}
