function branch(root: string, user: string) {
    return `WITH RECURSIVE folder_tree(id) AS (
    SELECT id FROM folders WHERE id = ${root} AND user_id = ${user}
    UNION ALL
    SELECT folders.id FROM folders JOIN folder_tree ON folders.parent_id = folder_tree.id
    WHERE folders.user_id = ${user}
) SELECT id FROM folder_tree`;
}

export const folderBranchSql = branch("?", "?");
export const keepRuleFolderBranch = branch(
    "keep_rule.folder_id",
    "keep_rule.user_id",
);
