const matchingHideRules = (articleId: string) => `SELECT arm.rule_id AS id
  FROM article_rule_matches arm
  JOIN rules hidden_rule ON hidden_rule.id = arm.rule_id
  WHERE arm.article_id = ${articleId}
    AND arm.feed_id = feeds.id
    AND hidden_rule.enabled = 1
    AND hidden_rule.action = 'hide'`;

// Expand each active folder rule down its own branch once per query.
// A null feed and a null folder mean the whole account.
const keepScope = `WITH RECURSIVE keep_scope(id, feed_id, folder_id) AS MATERIALIZED (
    SELECT id, feed_id, folder_id FROM rules
    WHERE user_id = @userId AND enabled = 1 AND action = 'keep'
    UNION ALL
    SELECT keep_scope.id, NULL, folders.id
    FROM keep_scope JOIN folders ON folders.parent_id = keep_scope.folder_id
    WHERE folders.user_id = @userId
)`;

const applicableKeepRules = `SELECT id FROM keep_scope
    WHERE (feed_id IS NULL OR feed_id = feeds.id)
      AND (folder_id IS NULL OR folder_id = feeds.folder_id)`;

const matchingKeepRules = (articleId: string) => `SELECT 1
    FROM article_rule_matches keep_match
    JOIN rules matched_keep_rule ON matched_keep_rule.id = keep_match.rule_id
    WHERE keep_match.article_id = ${articleId}
      AND keep_match.feed_id = feeds.id
      AND matched_keep_rule.enabled = 1
      AND matched_keep_rule.action = 'keep'`;

const feedsWithKeepRules = `${keepScope} SELECT id FROM feeds
    WHERE user_id = @userId AND EXISTS (${applicableKeepRules})`;

export const visibleClause = `NOT EXISTS (${matchingHideRules("feed_articles.article_id")})
    AND (feeds.id NOT IN (${feedsWithKeepRules}) OR EXISTS (${matchingKeepRules("feed_articles.article_id")}))`;

// One keep match satisfies all applicable keep rules. A hide match still wins.
export const hiddenRuleIds = `(${keepScope}
    SELECT json_group_array(id ORDER BY id) FROM (
        ${matchingHideRules("articles.id")}
        UNION ALL
        ${applicableKeepRules} AND NOT EXISTS (${matchingKeepRules("articles.id")})
    )
)`;
