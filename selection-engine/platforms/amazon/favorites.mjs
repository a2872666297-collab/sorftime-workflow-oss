// amazon/favorites.mjs — 关键词收藏夹（会改账号；只有用户明确 --save/--del 时才调用）
//
// API 收藏夹与 Sorftime 网页版收藏夹不互通（官方说明）；同一个文件夹最多 2000 个词。
// 这里只做薄的参数封装，返回原始响应；写操作必须由命令显式触发，不在自动流程里偷偷写。
import {guardedCall as callTool} from '../core/budget.mjs';

export async function addFavorite(keyword, {dict = 'core-words', site = 'US'} = {}) {
  return callTool('favorite_keyword', {keyword, dict, keyword_support_site: site});
}

export async function moveFavorite(keyword, {fromDict = 'core-words', toDict = 'long-tail-words', site = 'US'} = {}) {
  return callTool('change_favorite_keyword', {
    keyword,
    from_dict: fromDict,
    to_dict: toDict,
    keyword_support_site: site,
  });
}

export async function listFavorites({dict = null, site = 'US', page = 1} = {}) {
  return callTool('get_favorite_keyword', {...(dict ? {dict} : {}), keyword_support_site: site, page});
}

export async function listFavoriteDicts({site = 'US', page = 1} = {}) {
  return callTool('get_favorite_keyword_dict', {keyword_support_site: site, page});
}

export async function delFavorite(keyword, {dict = 'core-words', site = 'US'} = {}) {
  return callTool('del_favorite_keyword', {keyword, dict, keyword_support_site: site});
}
