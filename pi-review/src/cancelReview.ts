type Review = {
  id: string
  description: string
}

function describeReviewOption(review: Review): string {
  return `${review.description} (${review.id})`
}

export async function cancelReview(params: {
  reviews: Review[]
  select: (title: string, options: string[]) => Promise<string | undefined>
  cancel: (id: string) => void
  notify: (message: string, level?: 'info' | 'warning' | 'error') => void
}): Promise<void> {
  if (params.reviews.length === 0) {
    params.notify('No reviews are running.', 'info')
    return
  }

  let review = params.reviews[0]
  if (params.reviews.length > 1) {
    const options = params.reviews.map(describeReviewOption)
    const selected = await params.select('Cancel review', options)
    if (selected === undefined) return
    review = params.reviews[options.indexOf(selected)]
  }
  if (review === undefined) return

  params.cancel(review.id)
  params.notify(`Cancelling ${review.description}...`, 'info')
}
