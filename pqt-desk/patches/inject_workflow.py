#!/usr/bin/env python3
"""
Tu dong chen buoc ap dung thuong hieu & tinh nang PQT Desk vao file
.github/workflows/flutter-build.yml trong repo fork rustdesk/rustdesk cua ban.
"""
from __future__ import annotations
import re
import sys
from pathlib import Path


INJECT_STEP = """      - name: Apply PQT Desk Branding, Theme, Hide-CM & Auto-Updater
        shell: bash
        env:
          PQT_VERSION: ${{ github.event.inputs.pqt_version || '1.0.0' }}
          RENDEZVOUS_SERVER: ${{ secrets.RENDEZVOUS_SERVER }}
          RELAY_SERVER: ${{ secrets.RELAY_SERVER }}
          RS_PUB_KEY: ${{ secrets.RS_PUB_KEY }}
        run: |
          if [ -f "pqt-desk/patches/apply_pqt_desk.py" ]; then
            python3 pqt-desk/patches/apply_pqt_desk.py \\
              --repo "." \\
              --pqt-dir "pqt-desk" \\
              --version "$PQT_VERSION" \\
              --github-repo "${{ github.repository }}"
          fi
"""


def main():
    if len(sys.argv) < 2:
        print("Usage: python3 inject_workflow.py <path-to-forked-rustdesk-repo>")
        sys.exit(1)

    repo = Path(sys.argv[1]).resolve()
    wf_path = repo / ".github" / "workflows" / "flutter-build.yml"
    if not wf_path.exists():
        print(f"[LOI] Khong tim thay {wf_path}")
        sys.exit(1)

    text = wf_path.read_text(encoding="utf-8")
    if "apply_pqt_desk.py" in text:
        print("[OK] Workflow flutter-build.yml da duoc tich hop PQT Desk tu truoc.")
        return

    # 1. Bo sung input pqt_version vao workflow_dispatch neu chua co
    if "pqt_version:" not in text and "workflow_dispatch:" in text:
        text = re.sub(
            r"(workflow_dispatch:\s*\n)",
            "workflow_dispatch:\n    inputs:\n      pqt_version:\n        description: 'Phien ban PQT Desk (vd: 1.0.0, 1.0.1)'\n        required: false\n        default: '1.0.0'\n",
            text,
            count=1,
        )

    # 2. Chen buoc Apply PQT Desk ngay sau moi buoc actions/checkout
    pattern = r"(-\s+uses:\s+actions/checkout@[^\n]+\n(?:\s+with:\n(?:\s+[^\n]+\n)*)?)"
    new_text, count = re.subn(pattern, lambda m: m.group(1) + INJECT_STEP, text)

    if count == 0:
        print("[LOI] Khong tim thay buoc actions/checkout trong flutter-build.yml")
        sys.exit(1)

    wf_path.write_text(new_text, encoding="utf-8")
    print(f"[OK] Da chen buoc Apply PQT Desk vao {count} job trong flutter-build.yml!")


if __name__ == "__main__":
    main()
