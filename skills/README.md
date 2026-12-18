# Pipeline Studio · Agent Skills

Три переносимых навыка в формате SKILL.md для агентов с поддержкой MCP. Из корня репозитория выполните одну из команд.

```sh
# Claude Code
./scripts/install-studio-skills.sh --target claude

# Codex
./scripts/install-studio-skills.sh --target codex

# Другой клиент или установка в проект
./scripts/install-studio-skills.sh --dir .agents/skills
```

По умолчанию Claude Code получает навыки в `~/.claude/skills`, Codex в `~/.codex/skills`. Учитываются переменные CLAUDE_CONFIG_DIR и CODEX_HOME. Флаг --dir задаёт сам каталог навыков. Установка локальная. Существующие каталоги, файлы и ссылки пропускаются. Чтобы обновить навык, перенесите предыдущую версию за пределы папки skills и повторите команду. В Codex навыки доступны со следующего сообщения.

## Подключение

Установщик не меняет настройки MCP. Для полного набора инструментов запустите API и подключите [встроенный stdio MCP](../README.md#built-in-mcp) на том же компьютере. Команда сервера — абсолютный путь к `backend/target/debug/fhir-pipeline-api`, аргумент — `mcp`. Для API и MCP используйте один рабочий каталог или одинаковый абсолютный PIPELINE_DATA_DIR. Для проверки попросите агента вызвать `list_projects`.

Для Claude Code из корня проекта с уже запущенным API выполните один раз

```sh
claude mcp add --transport stdio fhir_studio -- "$PWD/backend/target/debug/fhir-pipeline-api" mcp
claude mcp get fhir_studio
```

Проверьте статус Connected. Для установки навыков только в текущий проект укажите `--dir .claude/skills`. [Документация Claude Code по навыкам](https://code.claude.com/docs/en/skills) и [подключению MCP](https://code.claude.com/docs/en/mcp).

## Примеры запросов

- **studio-assess** — Проверь выгрузку в папке northstar. Покажи заполненность по типам, главные ошибки и изменения с прошлого запуска. Без маппинга.
- **studio-contract** — Для Observation проверь профили US Core по FHIRPath. Покажи пересечения и записи без профиля. Пока не сохраняй.
- **studio-fml** — Проверь invalid-patient.json в Live. Объясни, можно ли исправить birthDate, покажи FML и перевалидируй. Без заморозки.
- **studio-fml** — Повтори запуск замороженной версии 7 на том же файле без отправки.

Подставьте свою папку относительно FHIR_SOURCE_DIR и реальный номер версии. Заморозка и отправка в песочницу OctoFHIR требуют явного запроса. Повторный запуск сам по себе ничего не отправляет.
