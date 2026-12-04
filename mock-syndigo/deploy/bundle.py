#!/usr/bin/env python3
"""Build a runtime-only archive suitable for the new demo guest."""
from pathlib import Path
import gzip
import subprocess
import sys
import tarfile

deploy = Path(__file__).resolve().parent
root = deploy.parents[1]
if len(sys.argv) != 2:
    raise SystemExit('Usage: python3 mock-syndigo/deploy/bundle.py /path/to/runtime.tar.gz')
out = Path(sys.argv[1]).resolve()
contents = [root / "LICENSE"]
for app in ('mock-syndigo', 'syndigo-mcp'):
    project = root / app
    subprocess.run(['npm', 'run', 'build'], cwd=project, check=True)
    contents.extend(project / name for name in ('package.json', 'package-lock.json'))
    output = project / ('dist/src' if app == 'mock-syndigo' else 'dist')
    for source in sorted((project / 'src').rglob('*.ts')):
        contents.append(output / source.relative_to(project / 'src').with_suffix('.js'))
ui = root / 'mock-syndigo/ui'
contents.extend(ui / name for name in ('app.js', 'catalog.js', 'field-scope.js', 'index.html', 'mark.svg',
                                       'page-data.js', 'proposals.js', 'record.js', 'shared.js', 'styles.css'))
seed = root / 'mock-syndigo/seed'
contents.extend(seed / (name + '.json') for name in
                ('attributes', 'feedback', 'history', 'products', 'recipients', 'manufacturer-evidence', 'editorial-sources',
                 'packaging-research', 'additional-sources', 'game-case-sources', 'taxonomy'))
contents.append(root / 'mock-syndigo/scripts/read-packaging.py')
contents.append(root / 'skill/syndigo-product-enrichment/scripts/feedback.py')
contents.extend(deploy / name for name in
                ('guest-install.sh', 'guest-env.py', 'guest-verify.sh',
                 'syndigo-feedback-digest.service', 'syndigo-feedback-digest.timer'))
# Keep build-machine paths, owners and timestamps out of the distributable archive.
with out.open('wb') as dest, gzip.GzipFile(fileobj=dest, mode='wb', filename='', mtime=0) as zipped, \
        tarfile.open(fileobj=zipped, mode='w') as bundle:
    for file in contents:
        if file.is_symlink() or not file.is_file():
            raise SystemExit(f'Expected a regular application file: {file.relative_to(root)}')
        arcname = Path('deploy', file.name) if file.parent == deploy else file.relative_to(root)
        entry = tarfile.TarInfo(arcname.as_posix())
        entry.size = file.stat().st_size
        entry.mode = 0o755 if file.suffix in {'.sh', '.py'} else 0o644
        with file.open('rb') as source:
            bundle.addfile(entry, source)
print(f'{len(contents)} files packaged in {out}')
