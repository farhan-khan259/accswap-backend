export async function nextTransactionId(db) {
  const counters = db.collection('counters')
  await counters.updateOne(
    { _id: 'dealTransaction' },
    { $setOnInsert: { value: 10000 } },
    { upsert: true },
  )
  const counter = await counters.findOneAndUpdate(
    { _id: 'dealTransaction' },
    { $inc: { value: 1 } },
    { returnDocument: 'after' },
  )
  return counter.value
}

export async function assignExistingTransactionIds(db) {
  const deals = db.collection('deals')
  const cursor = deals.find({ transactionId: { $exists: false } }, { projection: { _id: 1 } }).sort({ _id: 1 })
  for await (const deal of cursor) {
    const transactionId = await nextTransactionId(db)
    await deals.updateOne(
      { _id: deal._id, transactionId: { $exists: false } },
      { $set: { transactionId } },
    )
  }
}
