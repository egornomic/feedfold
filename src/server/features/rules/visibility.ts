import { keepRuleFolderBranch } from "../folders/branch.js";

const matchingHideRules = (articleId: string) => `SELECT arm.rule_id AS id
  FROM article_rule_matches arm
  JOIN rules hidden_rule ON hidden_rule.id = arm.rule_id
  WHERE arm.article_id = ${articleId}
    AND arm.feed_id = feeds.id
    AND hidden_rule.enabled = 1
    AND hidden_rule.action = 'hide'`;

const applicableKeepRules = `SELECT keep_rule.id
    FROM rules keep_rule
    WHERE keep_rule.user_id = feeds.user_id
      AND keep_rule.enabled = 1
      AND keep_rule.action = 'keep'
      AND (keep_rule.feed_id IS NULL OR keep_rule.feed_id = feeds.id)
      AND (
        keep_rule.folder_id IS NULL
        OR feeds.folder_id IN (${keepRuleFolderBranch})
      )`;

const matchingKeepRules = (articleId: string) => `SELECT 1
    FROM article_rule_matches keep_match
    JOIN rules matched_keep_rule ON matched_keep_rule.id = keep_match.rule_id
    WHERE keep_match.article_id = ${articleId}
      AND keep_match.feed_id = feeds.id
      AND matched_keep_rule.enabled = 1
      AND matched_keep_rule.action = 'keep'`;

// Folder ancestry depends only on the subscription. SQLite builds this
// set once per query, even when a feed has thousands of articles.
const feedsWithKeepRules = `SELECT feeds.id FROM feeds
    WHERE feeds.user_id = @userId AND EXISTS (${applicableKeepRules})`;

export const visibleClause = `NOT EXISTS (${matchingHideRules("feed_articles.article_id")})
    AND (feeds.id NOT IN (${feedsWithKeepRules}) OR EXISTS (${matchingKeepRules("feed_articles.article_id")}))`;

// One keep match satisfies all applicable keep rules. A hide match still wins.
export const hiddenRuleIds = `(
    SELECT json_group_array(id ORDER BY id) FROM (
        ${matchingHideRules("articles.id")}
        UNION ALL
        ${applicableKeepRules} AND NOT EXISTS (${matchingKeepRules("articles.id")})
    )
)`;
