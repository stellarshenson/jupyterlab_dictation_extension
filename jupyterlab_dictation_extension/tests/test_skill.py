"""The shipped skill teaches an agent to check both models, configure one with the user's acceptance and speak
in a per-chat profile, without ever accepting a licence for the user."""

from pathlib import Path

SKILL = Path(__file__).parents[2] / ".agents" / "skills" / "jupyterlab-dictation-extension" / "SKILL.md"


def skill():
    return SKILL.read_text("utf-8")


def test_the_skill_checks_both_models_through_one_status_acc_voice_118_skill():
    text = skill()

    assert "jupyterlab-dictation models" in text
    assert "jupyterlab-dictation voice status" in text
    assert "jupyterlab-dictation-extension/voice/status" in text
    assert "core, enhancer and refenhancer" in text
    assert "licence acceptance per licensor" in text


def test_the_skill_configures_with_the_users_acceptance_acc_voice_118_skill():
    text = skill()

    assert "voice configure --model core --accept-licence" in text
    assert "Apache-2.0 code, CC-BY-4.0 weights" in text
    assert "`refenhancer` has its own, MIT code, CC-BY-4.0 weights, accepted apart" in text
    assert "also enhancer, refenhancer" in text
    assert "pass `--accept-licence` only after a yes" in text
    assert "Never accept for them" in text


def test_the_skill_speaks_in_a_per_chat_profile_acc_voice_118_skill():
    text = skill()

    assert "voice profile add" in text
    assert "voice speak --profile" in text
    assert "Different chats may use different voices" in text
    assert "--enhancer/--no-enhancer" in text
    assert "--ref-enhance/--no-ref-enhance" in text


def test_the_skill_keeps_the_help_rule_and_stays_short_acc_voice_118_skill():
    text = skill()

    assert "`jupyterlab-dictation --help`" in text and "`jupyterlab-dictation <command> --help`" in text
    assert len(text.splitlines()) < 30
