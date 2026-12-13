"""The shipped skill teaches an agent to check both models, configure one with the user's acceptance and speak
in a per-chat profile, without ever accepting a licence for the user."""

import json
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
    body = [line for line in text.splitlines() if not line.startswith("<!-- improved")]
    assert len(body) < 30


def test_the_skill_backs_up_and_moves_profiles_acc_voice_202_portability_docs():
    text = skill()

    assert "voice profile export" in text
    assert "voice profile import" in text
    assert "back it up or move it to another machine" in text
    assert "--force" in text


def test_the_skill_rephrases_in_the_recommended_style_acc_voice_198_style_skill():
    text = skill()

    assert "rephrase the text in the style that applies" in text
    assert "the user's hint, else the profile's stored style" in text
    assert "--style" in text
    assert "at most 100 words" in text


def test_the_skill_makes_the_agent_use_the_stored_style_acc_voice_221_style_use():
    text = skill()

    assert "Before speaking, read the profile's stored style (`voice profile list` shows it)" in text
    assert "you MUST rephrase the text in the style that applies" in text
    assert "pass it with `--style`" in text
    assert "pass `--keep-text` instead only to keep the text unchanged on purpose" in text


def test_a_new_setup_starts_on_bark_acc_model_222_setup_bark():
    text = skill()
    schema = json.loads((Path(__file__).parents[2] / "schema" / "plugin.json").read_text("utf-8"))

    assert "jupyterlab-dictation init --model bark-3.0-clean --accept-licence" in text
    assert "init --model nemotron-streaming-en-0.6b" not in text
    assert schema["properties"]["model"]["default"] == "bark-3.0-clean"


def test_the_skill_writes_mathematics_in_latex_delimiters_acc_voice_207_math_skill():
    text = skill()

    assert "LaTeX inside dollar delimiters" in text
    assert "`$x^2 + y^2 = z^2$`" in text
    assert "math outside the delimiters is spoken as written" in text


def test_the_skill_description_names_the_speaking_triggers_acc_cli_226_skill_triggers():
    text = skill()
    description = [line for line in text.splitlines() if line.startswith("description:")][0]
    assert '"tell", "tell me", "say" or "speak" and the words are to be spoken aloud' in description
