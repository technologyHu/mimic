from mimic_core import __version__


def test_python_agent_package_has_version() -> None:
    assert __version__ == "0.1.0"
