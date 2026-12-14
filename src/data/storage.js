import { supabase } from '../lib/supabase'

const BUCKET = 'screenshots'
const MAX_FILE_SIZE = 10 * 1024 * 1024
const PAYOUT_MAX_FILE_SIZE = 5 * 1024 * 1024
const SIGNED_URL_CACHE_MS = 50 * 60 * 1000
const signedUrlCache = new Map()

async function compressImage(file, maxFileSize = MAX_FILE_SIZE) {
  if (!file || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    throw new Error('Choose a PNG, JPG, or WebP image.')
  }
  const limitMb = Math.round(maxFileSize / (1024 * 1024))
  if (file.size > maxFileSize) throw new Error(`Images must be ${limitMb} MB or smaller.`)

  const imageUrl = URL.createObjectURL(file)
  try {
    const image = await new Promise((resolve, reject) => {
      const imageElement = new Image()
      imageElement.onload = () => resolve(imageElement)
      imageElement.onerror = () => reject(new Error('Unable to load this image. Try another file.'))
      imageElement.src = imageUrl
    })
    const ratio = Math.min(1, 1200 / Math.max(image.width, image.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.width * ratio))
    canvas.height = Math.max(1, Math.round(image.height * ratio))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Image processing is not available in this browser.')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return await new Promise((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Unable to compress this image.')), 'image/jpeg', 0.8)
    })
  } finally {
    URL.revokeObjectURL(imageUrl)
  }
}

async function compressAvatar(file) {
  if (!file || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    throw new Error('Choose a PNG, JPG, or WebP image.')
  }
  if (file.size > 5 * 1024 * 1024) throw new Error('Choose an image that is 5 MB or smaller.')

  const imageUrl = URL.createObjectURL(file)
  try {
    const image = await new Promise((resolve, reject) => {
      const imageElement = new Image()
      imageElement.onload = () => resolve(imageElement)
      imageElement.onerror = () => reject(new Error('Unable to load this image. Try another file.'))
      imageElement.src = imageUrl
    })
    const side = Math.min(image.width, image.height)
    const sourceX = Math.round((image.width - side) / 2)
    const sourceY = Math.round((image.height - side) / 2)
    const canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 256
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Image processing is not available in this browser.')
    context.drawImage(image, sourceX, sourceY, side, side, 0, 0, 256, 256)
    return await new Promise((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Unable to compress this image.')), 'image/jpeg', 0.85)
    })
  } finally {
    URL.revokeObjectURL(imageUrl)
  }
}

async function uploadImage(path, file, maxFileSize = MAX_FILE_SIZE) {
  try {
    const blob = await compressImage(file, maxFileSize)
    const { error } = await supabase.storage.from(BUCKET).upload(path, blob, {
      contentType: 'image/jpeg',
      upsert: true,
    })
    if (error) return { path: null, error }
    signedUrlCache.delete(path)
    return { path, error: null }
  } catch (error) {
    return { path: null, error }
  }
}

export async function uploadScreenshot(userId, tradeId, kind, file) {
  if (!userId || !tradeId || !['before', 'after'].includes(kind)) {
    return { path: null, error: new Error('A user, trade, and screenshot type are required.') }
  }
  return uploadImage(`${userId}/${tradeId}/${kind}.jpg`, file)
}

export async function uploadJournalImage(userId, date, index, file) {
  if (!userId || !date || !Number.isInteger(index) || index < 1) {
    return { path: null, error: new Error('A user, journal date, and image number are required.') }
  }
  return uploadImage(`${userId}/journal/${date}/${index}.jpg`, file)
}

export async function uploadPayoutScreenshot(userId, payoutId, file) {
  if (!userId || !payoutId) {
    return { path: null, error: new Error('A user and payout id are required.') }
  }
  const suffix = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10)
  const fileName = `${Date.now()}-${suffix}.jpg`
  return uploadImage(`${userId}/payouts/${payoutId}/${fileName}`, file, PAYOUT_MAX_FILE_SIZE)
}

export async function uploadAvatar(userId, file) {
  if (!userId) return { path: null, error: new Error('Sign in before uploading a profile photo.') }
  const path = `${userId}/avatar/avatar.jpg`
  try {
    const blob = await compressAvatar(file)
    const { error } = await supabase.storage.from(BUCKET).upload(path, blob, {
      contentType: 'image/jpeg',
      upsert: true,
    })
    if (error) return { path: null, error }
    signedUrlCache.delete(path)
    return { path, error: null }
  } catch (error) {
    return { path: null, error }
  }
}

export async function getSignedUrl(path) {
  try {
    if (!path || typeof path !== 'string' || path.startsWith('data:')) return { url: path || null, error: null }
    const cached = signedUrlCache.get(path)
    if (cached && Date.now() - cached.createdAt < SIGNED_URL_CACHE_MS) {
      return { url: cached.url, error: null }
    }
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(path, 3600)
    if (error) return { url: null, error }
    signedUrlCache.set(path, { url: data.signedUrl, createdAt: Date.now() })
    return { url: data.signedUrl, error: null }
  } catch (error) {
    return { url: null, error }
  }
}

export async function deleteScreenshot(path) {
  if (!path || path.startsWith('data:')) return { error: null }
  try {
    const { error } = await supabase.storage.from(BUCKET).remove([path])
    if (!error) signedUrlCache.delete(path)
    return { error }
  } catch (error) {
    return { error }
  }
}

export async function deleteTradeScreenshots(userId, tradeId) {
  if (!userId || !tradeId) return { error: new Error('A user and trade are required.') }
  try {
    const paths = [`${userId}/${tradeId}/before.jpg`, `${userId}/${tradeId}/after.jpg`]
    const { error } = await supabase.storage.from(BUCKET).remove(paths)
    if (!error) paths.forEach((path) => signedUrlCache.delete(path))
    return { error }
  } catch (error) {
    return { error }
  }
}

export async function deletePayoutScreenshots(userId, payoutId, knownPaths = []) {
  if (!userId || !payoutId) return { error: new Error('A user and payout are required.') }
  try {
    const pathSet = new Set(
      (Array.isArray(knownPaths) ? knownPaths : []).filter(
        (path) => typeof path === 'string' && path.trim() && !path.startsWith('data:'),
      ),
    )
    const folder = `${userId}/payouts/${payoutId}`
    const { data: listed, error: listError } = await supabase.storage.from(BUCKET).list(folder, { limit: 100 })
    if (!listError && Array.isArray(listed)) {
      for (const item of listed) {
        if (item?.id !== null && item?.name) pathSet.add(`${folder}/${item.name}`)
      }
    }
    const paths = [...pathSet]
    if (!paths.length) return { error: null }
    const { error } = await supabase.storage.from(BUCKET).remove(paths)
    if (!error) paths.forEach((path) => signedUrlCache.delete(path))
    return { error }
  } catch (error) {
    return { error }
  }
}

export async function deleteUserScreenshots(userId) {
  if (!userId) return { error: new Error('A user is required.') }
  try {
    const files = []
    const folders = [userId]
    while (folders.length) {
      const folder = folders.pop()
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await supabase.storage.from(BUCKET).list(folder, { limit: 1000, offset })
        if (error) return { error }
        for (const item of data || []) {
          const path = `${folder}/${item.name}`
          if (item.id === null) folders.push(path)
          else files.push(path)
        }
        if (!data || data.length < 1000) break
      }
    }
    for (let offset = 0; offset < files.length; offset += 100) {
      const batch = files.slice(offset, offset + 100)
      const { error } = await supabase.storage.from(BUCKET).remove(batch)
      if (error) return { error }
      batch.forEach((path) => signedUrlCache.delete(path))
    }
    return { error: null }
  } catch (error) {
    return { error }
  }
}
