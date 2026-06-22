from __future__ import annotations

import json

from .context import input_summary
from .schemas import SkillCreatorAgentRequest, SkillGenerationContext


SKILL_CREATOR_REFERENCE_URL = "https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md"


def build_skill_creator_agent_request(
    context: SkillGenerationContext,
) -> SkillCreatorAgentRequest:
    prompt = f"""You are generating a Mimic skill package.

Hard requirement: 使用 skill-creator 技能创建/更新技能. The Agent runtime must invoke the Anthropic skill-creator skill before writing package files.
Reference skill source: {SKILL_CREATOR_REFERENCE_URL}

Follow the Anthropic skill-creator constraints:
- SKILL.md frontmatter must include name and description.
- Skill names must use lowercase letters, digits, and hyphens, under 64 characters.
- Keep SKILL.md concise and put detailed material in references/.
- Write references/task-model.json and references/capability-plan.json.
- Put deterministic execution logic in scripts/.
- Put reusable templates or output resources in assets/ when needed.
- 不要生成 README, INSTALLATION_GUIDE.md, QUICK_REFERENCE.md, CHANGELOG.md, or other auxiliary docs.
- Return a complete SkillPackage file list for Mimic preview.

This MVP request is saved for the real Agent runtime. The local deterministic runner may produce a closed-loop preview without network access or installation.

SkillGenerationContext:
{json.dumps(context.model_dump(by_alias=True), ensure_ascii=False, indent=2)}
"""

    return SkillCreatorAgentRequest(
        skill_reference_url=SKILL_CREATOR_REFERENCE_URL,
        prompt=prompt,
        context=context,
        runtime_note=(
            "MVP deterministic local runner; this request text is the contract "
            "for a future real Agent runtime and requires Anthropic skill-creator."
        ),
        summary=input_summary(context),
    )
