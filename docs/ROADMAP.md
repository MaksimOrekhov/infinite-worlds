# Последовательность разработки

Текущий статус и критерии приёмки ведутся в [GitHub Issues](https://github.com/MaksimOrekhov/infinite-worlds/issues). Продуктовый горизонт и условия MVP описаны в [проектном контексте](PROJECT_CONTEXT.md).

| Issue                                                           | Результат                                               | Зависимости по Issues |
| --------------------------------------------------------------- | ------------------------------------------------------- | --------------------- |
| [#1](https://github.com/MaksimOrekhov/infinite-worlds/issues/1) | Воспроизводимый bootstrap web и API, документация и CI  | —                     |
| [#2](https://github.com/MaksimOrekhov/infinite-worlds/issues/2) | Контракты кампании и устойчивое хранение в SQLite       | #1                    |
| [#3](https://github.com/MaksimOrekhov/infinite-worlds/issues/3) | Детерминированный игровой ход и mock-провайдер          | #2                    |
| [#4](https://github.com/MaksimOrekhov/infinite-worlds/issues/4) | Тематический интерфейс и адаптивное погружение на mock  | #3                    |
| [#5](https://github.com/MaksimOrekhov/infinite-worlds/issues/5) | Текстовый провайдер, телеметрия и контроль бюджета      | #3                    |
| [#6](https://github.com/MaksimOrekhov/infinite-worlds/issues/6) | Генератор кампаний и Narrative Director                 | #3, #5                |
| [#7](https://github.com/MaksimOrekhov/infinite-worlds/issues/7) | Сборка контекста и долговременная память персонажей     | #2, #3, #5            |
| [#8](https://github.com/MaksimOrekhov/infinite-worlds/issues/8) | Плейтест вертикального среза E.V.A. и критерии качества | #4, #5, #6, #7        |
