"""Build the installable skill with its license and runtime files."""
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZipFile, ZipInfo

root = Path(__file__).resolve().parent
skill = "syndigo-product-enrichment"
target = root / (skill + ".zip")
with NamedTemporaryFile(dir=root, delete=False) as temp:
    staging = Path(temp.name)
try:
    with ZipFile(staging, "w") as archive:
        sources = {
            "SKILL.md": root / skill / "SKILL.md",
            "scripts/feedback.py": root / skill / "scripts/feedback.py",
            "LICENSE": root.parent / "LICENSE",
        }
        for name, source in sources.items():
            path = Path(skill, name)
            member = ZipInfo(path.as_posix(), (1980, 1, 1, 0, 0, 0))
            member.create_system = 3
            member.external_attr = 0o100644 << 16
            archive.writestr(member, source.read_bytes())
    staging.chmod(0o644)
    staging.replace(target)
finally:
    staging.unlink(missing_ok=True)
