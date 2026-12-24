@phone @owner
Feature: Reading on a phone
  The owner reads, marks and comments on papers on a phone.

  Background:
    Given today has 15 papers

  Scenario: The bar with the last 7 days stays while scrolling, and Contents jumps to a paper
    When the owner opens their page
    And clicks the 10th title of today in Contents
    Then today's 10th paper is at the top of the window
    And the bar with the last 7 days is at the top of the window

  Scenario: A swipe marks a paper read, and a highlight and a comment made on the phone stay after a reload
    When the owner opens their page
    And swipes today's 2nd paper to the left
    And highlights the first sentence of its abstract
    And comments "Is this the main claim?" on the second sentence of its abstract
    And reloads the page
    Then today's 2nd paper shows read to the Abstract
    And the first sentence of its abstract shows highlighted
    And the paper shows the comment "Is this the main claim?" quoting the second sentence of its abstract

  Scenario: Mid-swipe, a paper's pinned title slides with it and the button's name shows whole behind it
    Given today's 2nd paper has an abstract longer than the window
    When the owner opens their page
    And scrolls to the middle of today's 2nd paper's abstract
    And holds today's 2nd paper 150 px to the left
    Then the pinned title of today's 2nd paper is 150 px to the left too
    And "Abstract" shows whole behind the paper

  Scenario: A comment is written in a sheet at the bottom of the window
    When the owner types "Check the baseline." in a new comment on today's 2nd paper
    Then the comment box is in a sheet at the bottom of the window

  Scenario: Reading a long month on the phone: read buttons first, the views back on scrolling up, Search in the bar's menu, and a closed PDF returns to its paper
    Given the 29 days before today have 15 papers each
    And 2 of today's papers are read to the Abstract
    When the owner opens their page
    Then today's papers show, and the row of buttons under today's 1st paper starts with Abstract and Paper
    When the owner scrolls to today's 12th paper
    And opens its PDF, and the page is loaded again on the way back
    Then today's 12th paper is where it was in the window
    When the owner scrolls up a little
    Then Selected, Papers, News and Logs show above the bar with the last 7 days
    When the owner scrolls down again
    Then only the bar with the last 7 days is at the top of the window
    When the owner opens the bar's menu and picks "abstract read" in Search
    Then Papers shows those 2 papers only
    When the owner picks "any time" and "read or not" in the bar's menu and scrolls to the end of Papers
    Then the oldest of the 30 days shows, with its 15 papers

  Scenario: Searching every month on the phone: a tap shows at once, every paper tagged To read shows, and a day picked in Contents comes to the top
    Given the 120 days before today have 15 papers each
    And every 7th of those papers is tagged To read
    And the older months' files are slow to arrive
    When the owner opens their page
    And opens the bar's menu and picks "any time" in Search
    Then "any time" shows picked while the older months are still loading, and Search says it is still looking
    When the older months have arrived
    Then Search no longer says it is looking
    When the owner picks "To read" in the bar's menu
    Then Papers shows every paper tagged To read, from the oldest day to today, and nothing else
    When the owner picks the day 100 days ago in the bar's menu
    Then that day is at the top of the window, open, showing its papers tagged To read

  @skip
  Scenario: A comment that couldn't be saved says so, and Retry saves it
    Given the site can't save comments
    When the owner comments "Check the baseline." on today's 2nd paper
    Then the page says "Not saved"
    When the site can save comments again
    And the owner opens the paper's comments and presses Retry
    And reloads the page
    Then the paper shows the comment "Check the baseline."

  @skip
  Scenario: After the digests couldn't load, Refresh loads them
    Given the digests can't load
    When the owner opens their page
    Then the page says "Couldn't load digests"
    When the digests can load again
    And the owner presses Refresh
    Then today's papers show
