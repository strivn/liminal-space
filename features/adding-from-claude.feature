Feature: Adding a paper from Claude
  A paper the owner asks Claude to add shows on both pages a few minutes later.

  Scenario: A paper Claude adds is queued, and shows on both pages once the add run has carried it out
    Given arXiv has the paper "Attention Is All You Need"
    When Claude adds it through the connector
    Then Claude is told it is queued and to check the page in a few minutes
    When the add run carries the request out
    Then the public page shows "Attention Is All You Need" under today
    And the owner's page shows "Attention Is All You Need" under today

  @skip
  Scenario: Claude can tell the owner why a paper wasn't added
    Given arXiv has no paper with the id "2612.99999"
    When Claude adds that id through the connector
    And the add run carries the request out
    And the owner asks Claude what happened
    Then Claude is told that the paper wasn't added, and why
