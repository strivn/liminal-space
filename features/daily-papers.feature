Feature: The morning's papers arrive
  A paper the morning scripts add shows on both pages.

  Scenario: A lab's blog post shows the figure the scout picked, not its cover image
    Given OpenAI's blog has the post "Combatting adversarial distillation" with a cover image and a diagram
    When the morning scripts add the post, the scout picks its diagram and the day is pushed
    Then the public page shows the diagram under the post's description
    And the diagram opens the post

  Rule: A paper's title opens its published PDF, or its preprint's PDF when it has no published one; the conference mark opens the published page, and the preprint's logo opens the preprint's page

    Scenario: A paper added this morning shows on both pages and opens its published PDF
      Given arXiv has the paper "Attention Is All You Need"
      And NeurIPS 2017's proceedings list it, with its PDF
      When the morning scripts add it, without a venue, and push the day
      Then the public page shows "Attention Is All You Need" under today
      And the owner's page shows "Attention Is All You Need" under today
      And the public page shows "paper · NeurIPS 2017 · proceedings.neurips.cc · arXiv 1706.03762" above its title
      And its title opens its NeurIPS 2017 PDF, the conference mark opens its NeurIPS 2017 page, and the arXiv logo opens its arXiv page

    Scenario: A paper only on arXiv opens its arXiv PDF
      Given arXiv has the paper "Chain of Thought Monitorability: A New and Fragile Opportunity for AI Safety"
      When the morning scripts add it and push the day
      Then the public page shows "Chain of Thought Monitorability: A New and Fragile Opportunity for AI Safety" under today
      And its title opens its arXiv PDF, with no conference mark, and the arXiv logo opens its arXiv page
