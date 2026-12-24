Feature: Reading the page
  The owner reads, marks and comments on papers; a visitor sees the same papers without the owner's reading.

  Background:
    Given yesterday has 10 papers
    And today has 15 papers
    And today's 9th paper is on arXiv and accepted at NeurIPS 2026, whose proceedings aren't out yet
    And today's 10th paper is on arXiv and has a published version in NeurIPS's proceedings
    And today's 11th and 12th papers come from the ACL Anthology and PoPETs, with no arXiv id
    And today's 13th paper is a journal paper known only by its DOI
    And 3 of today's papers are read to the Abstract
    And 1 of today's papers is read to the Paper
    And today has an entry in Chinese, "估值 410 亿美元，贝佐斯打造「物理世界的 OpenAI」", with its words prepared

  Scenario: Both pages show the same papers and news, only the owner's shows the reading, and Chinese words can be studied
    When a visitor opens the public page and the owner opens their page
    And the visitor presses "P"
    Then both show Papers with today's 15 papers in the same order, and no news
    And today's 10th paper names NeurIPS 2026, its DOI and its arXiv id above its title, which opens its published version
    And today's 12th paper names PETS 2026 and its DOI above its title, with the conference mark and no arXiv logo
    And only the owner's page has Abstract, Paper, Like, Dislike and Comment buttons
    And only the owner's page says today's square has 4 of 15 read, with a crown
    And only the owner's page says yesterday's square has 0 of 10 read, with no crown
    When the visitor hovers a word in the title of today's 1st paper
    Then no word tooltip opens
    When the visitor presses "N"
    Then News shows the Chinese entry and no paper, with its key marked as the current view
    When the visitor hovers "估值" in the Chinese entry's title
    Then the visitor sees "gūzhí" under "估值", and a second later "valuation"
    And the visitor sees "估" drawn with "gū" under it and "值" drawn with "zhí" under it
    And the visitor sees that "亻" gives "估" its meaning and "古" its sound
    When the visitor hovers "贝佐斯" in the Chinese entry's title
    Then the visitor sees "Bèizuǒsī" and "Bezos", with no drawn characters
    When the visitor clicks "估值" in the Chinese entry's title
    Then the Chinese entry's article opens

  @owner
  Scenario: Clicking a title in Contents brings that paper to the top
    When the owner opens their page
    And clicks the 8th title of today in Contents
    Then today's 8th paper is at the top of the window

  @owner
  Scenario: Reading a paper in depth rates it OK, and highlights and comments made with the keyboard, formulas included, stay after a reload
    Given yesterday's 2nd paper's abstract reads "MoE models decouple FLOPs per token ($M$) and total parameters ($N$). They serve as proxies for compute and storage."
    When the owner opens yesterday on the heatmap
    And marks yesterday's 2nd paper as read to the Paper
    And comments "Check the baseline." on it
    And selects "FLOPs per token ($M$)" in its abstract and presses "H"
    And selects "total parameters ($N$)" in its abstract and presses "C"
    And types "Is N every expert?", presses Shift+Enter, types "Check table 2." and presses Enter
    And reloads the page
    And opens yesterday on the heatmap
    Then yesterday's 2nd paper shows read to the Paper and OK
    And yesterday's square has 1 of 10 read, with a crown
    And the paper shows the comment "Check the baseline."
    And the paper shows the comment "Is N every expert?" and "Check table 2." on two lines, quoting "total parameters ($N$)" with its formula typeset
    And "FLOPs per token ($M$)" shows highlighted, its formula included
    When the owner picks "any time", "commented" and "highlighted" in Search
    Then Papers shows yesterday's 2nd paper and nothing else
    And today's square still has 4 of 15 read
    And the public page shows none of it

  @owner
  Scenario: A press made after the owner's sign-in ended is undone and says it wasn't saved
    When the owner opens their page
    And the owner's sign-in ends
    And marks today's 8th paper as read to the Paper
    Then the page says "Not saved"
    And today's square still has 4 of 15 read
    When the owner signs in again
    And marks today's 8th paper as read to the Paper
    And reloads the page
    Then today's square has 5 of 15 read

  @owner
  Scenario: A link to a paper in an older month opens on that paper, and Back returns to the reading place
    Given a day 2 months ago has 5 papers
    When the owner opens their page
    And clicks the 12th title of today in Contents
    And follows a link to the 3rd paper of the day 2 months ago
    Then that paper is at the top of the window
    When the owner goes back
    Then today's 12th paper is at the top of the window

  @owner
  Scenario: A narrow window with a mouse keeps the desktop page
    Given the window is 500px wide
    When the owner opens their page
    Then the page has no bar with the last 7 days

  @owner
  Scenario: Takeaways and comments open beside a paper's buttons, not over them
    Given the window is 1280px wide
    When the owner opens their page
    And the owner opens Takeaways on today's 1st paper
    Then every button beside today's 1st paper shows left of the panel
    When the owner closes the panel
    And the owner opens Comments on today's 1st paper
    Then every button beside today's 1st paper shows left of the panel

  @owner
  Scenario: A paper the owner selects shows with their note on the public page's Selected
    When the owner opens their page
    And selects today's 2nd paper
    And writes the note "Changed how I read monitor results." on it in Selected
    And a visitor opens the public page the next morning
    Then the public page opens on Selected
    And Selected lists today's 2nd paper under its OpenAlex topic, with the note "Changed how I read monitor results."

  @skip @owner
  Scenario: A note that couldn't be saved stays in its box
    Given the owner selected today's 1st paper
    And the site can't save notes
    When the owner writes the note "Strong baseline." in Selected
    Then the page says "Not saved"
    And the note's box still reads "Strong baseline."

  @skip @owner
  Scenario: A page left open overnight shows the new day's papers, but not while a comment is being written
    Given the owner's page has been open since yesterday
    And today's papers were published this morning
    When the owner returns to the page while a comment is half written
    Then the half-written comment is still there
    When the owner saves the comment and returns to the page later
    Then today's papers show at the top

  @skip @owner
  Scenario: The owner turns notifications on, and off again
    When the owner opens their page and turns on notifications
    Then the site can notify this device
    When the owner turns off notifications
    Then the site no longer notifies this device

  Rule: Papers and News show only the entries the Search sentence describes

    Scenario: A visitor reads only the papers about one topic
      Given 3 of today's papers have the OpenAlex topic "Adversarial Robustness in Machine Learning"
      When a visitor opens the public page
      And picks "Adversarial Robustness in Machine Learning" as the subject in Search
      Then Papers shows those 3 papers and nothing else

    Scenario: A keyword under a paper narrows Papers and keeps the other choices
      Given today's 2nd paper has the OpenAlex keyword "jailbreak detection"
      When a visitor opens the public page
      And picks "papers" as the kind in Search
      And clicks the keyword "jailbreak detection" under today's 2nd paper
      Then Search reads "Show me papers about jailbreak detection"
      And Papers shows today's 2nd paper and nothing else

    Scenario: Papers from one venue show together, however their venue is written
      Given today's 1st paper's venue is "ACL Findings 2026" and its 2nd paper's is "ACL 2026 Findings"
      When a visitor opens the public page
      And picks "ACL 2026 Findings" as the venue in Search
      Then Papers shows today's 1st and 2nd papers and nothing else

    @owner
    Scenario: The owner finds every unread paper, in any month
      Given a day 2 months ago has 5 papers
      When the owner opens their page
      And picks "any time" and "unread" in Search
      Then Papers shows 26 papers, every one unread
