export const folderBranchSql = `WITH RECURSIVE folder_tree(id) AS (
    SELECT id FROM folders WHERE id = @folderId AND user_id = @userId
    UNION ALL
    SELECT folders.id FROM folders JOIN folder_tree ON folders.parent_id = folder_tree.id
    WHERE folders.user_id = @userId
) SELECT id FROM folder_tree`;
